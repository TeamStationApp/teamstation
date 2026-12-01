package app.teamstation.cameraman.sentry

import app.teamstation.observability.NativeSentryPrivacy
import io.sentry.Hint
import io.sentry.JsonSerializer
import io.sentry.SentryEnvelope
import io.sentry.SentryEnvelopeItem
import io.sentry.SentryEvent
import io.sentry.SentryOptions
import io.sentry.protocol.DebugImage
import io.sentry.protocol.DebugMeta
import io.sentry.protocol.SentryException
import io.sentry.protocol.SentryStackFrame
import io.sentry.protocol.SentryStackTrace
import io.sentry.transport.ITransport
import io.sentry.transport.RateLimiter
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** What `NativeSentryPrivacy.scrub` keeps so Sentry can group a crash and de-obfuscate its trace. */
class NativeSentryScrubTest {
    private val serializer = JsonSerializer(SentryOptions())

    private fun event(vararg frames: SentryStackFrame, type: String = "IllegalStateException", module: String? = "java.lang") =
        SentryEvent().apply {
            exceptions = listOf(SentryException().apply {
                this.type = type
                this.module = module
                value = "private-canary"
                stacktrace = SentryStackTrace(frames.toList())
            })
        }

    private fun jvmFrame(index: Int) = SentryStackFrame().apply {
        module = "a.b.C$index"
        function = "m$index"
        filename = "SourceFile"
        lineno = index + 1
    }

    /** The event as the transport re-scrubs and delivers it, read back from the wire. */
    private fun throughTransport(event: SentryEvent): SentryEvent {
        val sent = mutableListOf<ByteArray>()
        val delegate = object : ITransport {
            override fun send(envelope: SentryEnvelope, hint: Hint) {
                val bytes = ByteArrayOutputStream()
                serializer.serialize(envelope, bytes)
                sent.add(bytes.toByteArray())
            }
            override fun flush(timeoutMillis: Long) {}
            override fun getRateLimiter(): RateLimiter? = null
            override fun close() {}
            override fun close(restarting: Boolean) {}
        }
        NativeSentryPrivacy.transport(delegate, serializer)
            .send(SentryEnvelope(event.eventId, null, listOf(SentryEnvelopeItem.fromEvent(serializer, event))), Hint())
        assertEquals(1, sent.size)
        return serializer.deserializeEnvelope(sent[0].inputStream())!!.items.first().getEvent(serializer)!!
    }

    @Test fun `keeps JVM frames with module, function, file and line`() {
        val out = NativeSentryPrivacy.scrub(event(*Array(40) { jvmFrame(it) }))
        val frames = out.exceptions!!.single().stacktrace!!.frames!!
        assertEquals(32, frames.size)
        frames.forEachIndexed { i, frame ->
            val index = i + 8
            assertEquals("a.b.C$index", frame.module)
            assertEquals("m$index", frame.function)
            assertEquals("SourceFile", frame.filename)
            assertEquals(index + 1, frame.lineno)
            assertNull(frame.colno)
            assertNull(frame.isInApp)
            assertNull(frame.platform)
            assertNull(frame.`package`)
            assertNull(frame.instructionAddr)
        }
    }

    @Test fun `drops a JVM frame whose names are not code names`() {
        val badModule = jvmFrame(1).apply { module = "a b/private-canary" }
        val badFunction = jvmFrame(2).apply { function = "m\nprivate-canary" }
        val oddFile = jvmFrame(3).apply { filename = "/private canary/File.kt"; lineno = 0 }
        val textFunctions = listOf("m private-canary", "m@private-canary", "m'private", "\"m\"", "1m", "")
            .map { name -> jvmFrame(4).apply { function = name } }
        val frames = NativeSentryPrivacy.scrub(event(badModule, badFunction, oddFile, *textFunctions.toTypedArray()))
            .exceptions!!.single().stacktrace!!.frames!!
        assertEquals(1, frames.size)
        assertEquals("a.b.C3", frames[0].module)
        assertNull(frames[0].filename)
        assertNull(frames[0].lineno)
    }

    @Test fun `keeps JVM method names compilers and R8 write`() {
        val names = listOf("<init>", "<clinit>", "lambda\$onCreate\$0", "access\$getFoo\$p", "\$r8\$lambda\$Ab-c_D", "setColor-8_81llA", "a")
        val frames = NativeSentryPrivacy.scrub(event(*names.map { name -> jvmFrame(5).apply { function = name } }.toTypedArray()))
            .exceptions!!.single().stacktrace!!.frames!!
        assertEquals(names, frames.map { it.function })
    }

    @Test fun `drops frame variables and source context`() {
        val frame = jvmFrame(0).apply {
            vars = mapOf("password" to "private-canary")
            contextLine = "val secret = \"private-canary\""
            preContext = listOf("private-canary")
            postContext = listOf("private-canary")
            absPath = "/data/user/0/private-canary/SourceFile"
        }
        val out = NativeSentryPrivacy.scrub(event(frame)).exceptions!!.single().stacktrace!!.frames!!.single()
        assertNull(out.vars)
        assertNull(out.contextLine)
        assertNull(out.preContext)
        assertNull(out.postContext)
        assertNull(out.absPath)
        val bytes = ByteArrayOutputStream()
        serializer.serialize(throughTransport(event(frame)), bytes.writer())
        assertFalse(bytes.toString().contains("private-canary"))
    }

    @Test fun `keeps today's allowlist for JS frames`() {
        val unlisted = SentryStackFrame().apply { filename = "app:///private-canary.js"; lineno = 4; colno = 2; function = "f" }
        val listed = SentryStackFrame().apply { filename = "app:///index.android.bundle"; lineno = 7; colno = 9; function = "g" }
        val frames = NativeSentryPrivacy.scrub(event(unlisted, listed)).exceptions!!.single().stacktrace!!.frames!!
        assertEquals(1, frames.size)
        assertEquals("index.android.bundle", frames[0].filename)
        assertEquals(7, frames[0].lineno)
        assertEquals(9, frames[0].colno)
        assertNull(frames[0].function)
    }

    @Test fun `keeps a JVM exception type and module`() {
        val out = NativeSentryPrivacy.scrub(event(type = "a.b.c", module = "a.b")).exceptions!!.single()
        assertEquals("a.b.c", out.type)
        assertEquals("a.b", out.module)
        assertEquals("internal", out.value)
    }

    @Test fun `replaces a type that is not a class name`() {
        val out = NativeSentryPrivacy.scrub(event(type = "bad type!", module = "bad module!")).exceptions!!.single()
        assertEquals("Error", out.type)
        assertNull(out.module)
        assertEquals("internal", out.value)
        assertEquals("Error", NativeSentryPrivacy.scrub(SentryEvent()).exceptions!!.single().type)
    }

    @Test fun `keeps only the proguard debug image's type and uuid`() {
        val uuid = "7a1f3c2e-9b4d-4e8f-a6c5-0d2b1e3f4a5b"
        val source = event().apply {
            debugMeta = DebugMeta().apply {
                images = listOf(
                    DebugImage().apply { type = "proguard"; this.uuid = uuid; codeFile = "private-canary"; debugFile = "private-canary" },
                    DebugImage().apply { type = "jvm"; debugId = "jvm-id" },
                    DebugImage().apply { type = "elf"; debugId = "elf-id"; codeFile = "/data/app/libapp.so" },
                    DebugImage().apply { type = "proguard"; this.uuid = "not a uuid!" },
                    DebugImage().apply { type = "proguard" },
                    DebugImage().apply { type = "macho"; this.uuid = uuid },
                )
            }
        }
        for (out in listOf(NativeSentryPrivacy.scrub(source), throughTransport(source))) {
            val image = out.debugMeta!!.images!!.single()
            assertEquals("proguard", image.type)
            assertEquals(uuid, image.uuid)
            assertNull(image.codeFile)
            assertNull(image.debugFile)
            assertNull(image.debugId)
            assertNull(image.imageAddr)
            assertNull(image.arch)
        }
        assertNull(NativeSentryPrivacy.scrub(event().apply { debugMeta = DebugMeta().apply { images = listOf(DebugImage().apply { type = "elf" }) } }).debugMeta)
        assertNull(NativeSentryPrivacy.scrub(event()).debugMeta)
    }

    @Test fun `keeps the environment`() {
        for (name in listOf("develop8", "production")) {
            val source = event().apply { environment = name }
            assertEquals(name, NativeSentryPrivacy.scrub(source).environment)
            assertEquals(name, throughTransport(source).environment)
        }
        val bad = event().apply { environment = "Bad Env!" }
        assertNull(NativeSentryPrivacy.scrub(bad).environment)
        assertNull(throughTransport(bad).environment)
    }

    @Test fun `keeps the java platform`() {
        for (name in listOf("java", "javascript", "native")) {
            val source = event().apply { platform = name }
            assertEquals(name, NativeSentryPrivacy.scrub(source).platform)
            assertEquals(name, throughTransport(source).platform)
        }
        val other = event().apply { platform = "other" }
        assertNull(NativeSentryPrivacy.scrub(other).platform)
        assertNull(throughTransport(other).platform)
    }
}
