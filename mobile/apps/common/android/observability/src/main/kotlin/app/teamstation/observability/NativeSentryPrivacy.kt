package app.teamstation.observability

import android.content.Context
import java.net.URI
import io.sentry.SentryEvent
import io.sentry.SentryLevel
import io.sentry.AsyncHttpTransportFactory
import io.sentry.Hint
import io.sentry.ISerializer
import io.sentry.SentryEnvelope
import io.sentry.SentryEnvelopeItem
import io.sentry.SentryItemType
import io.sentry.hints.Retryable
import io.sentry.hints.SubmissionResult
import io.sentry.transport.ITransport
import io.sentry.util.HintUtils
import io.sentry.android.core.SentryAndroid
import io.sentry.android.core.SentryAndroidOptions
import io.sentry.protocol.DebugImage
import io.sentry.protocol.DebugMeta
import io.sentry.protocol.SentryException
import io.sentry.protocol.SentryStackFrame
import io.sentry.protocol.SentryStackTrace

/** The JS beforeSend hook never sees native crashes. Both hosts use this boundary. */
object NativeSentryPrivacy {
    fun configure(options: SentryAndroidOptions) {
        options.isSendDefaultPii = false
        options.isEnableAutoSessionTracking = false
        options.isSendClientReports = false
        options.isAttachScreenshot = false
        options.isAttachViewHierarchy = false
        options.maxBreadcrumbs = 0
        options.setBeforeSend { event, _ -> scrub(event) }
        options.setBeforeBreadcrumb { _, _ -> null }
        options.setTransportFactory { settings, request ->
            transport(AsyncHttpTransportFactory().create(settings, request), settings.serializer)
        }
    }

    /** Cached NDK envelopes can also contain minidumps or attachments: none leave the device. */
    fun transport(delegate: ITransport, serializer: ISerializer): ITransport = object : ITransport by delegate {
        override fun send(envelope: SentryEnvelope, hint: Hint) {
            val items = envelope.items.take(50).mapNotNull { item ->
                try {
                    if (item.header.type != SentryItemType.Event || item.header.length > 262144) null
                    else item.getEvent(serializer)?.let { SentryEnvelopeItem.fromEvent(serializer, scrub(it)) }
                } catch (_: Exception) { null }
            }
            if (items.isEmpty()) {
                val result = HintUtils.getSentrySdkHint(hint)
                (result as? Retryable)?.setRetry(false)
                (result as? SubmissionResult)?.setResult(true)
                return
            }
            delegate.send(SentryEnvelope(envelope.header.eventId, null, items), hint)
        }
    }

    /**
     * Starts the native SDK on [dsn], the build's crash DSN or, without one, its log DSN; one
     * that is not a valid public Sentry key starts nothing. [environment] tells develop and production builds apart.
     */
    fun start(context: Context, dsn: String, version: String, build: String, environment: String) {
        val valid = try {
            val url = URI(dsn)
            url.scheme == "https" && !url.host.isNullOrEmpty() && url.query == null && url.fragment == null &&
                Regex("^[A-Za-z0-9_-]{1,64}$").matches(url.rawUserInfo ?: "") &&
                Regex("^/[0-9]{1,20}$").matches(url.path ?: "")
        } catch (_: Exception) { false }
        if (!valid) return
        SentryAndroid.init(context) { options ->
            options.dsn = dsn
            options.release = "app.teamstation.app@$version+$build"
            options.environment = environment
            configure(options)
        }
    }

    const val PRODUCT_HOST = "app.teamstation.app"
    private const val WEB_HOST = "web.teamstation.app"

    /**
     * The Sentry environment for the server host a build talks to, by the rule of JS
     * `sentryEnvironment` (`src/common/sentry/environment.ts`): `production` for either product
     * host, a development seat's own name for its host, and `development` for anything local.
     * Two differences, both deliberate: an empty host here is the product host, because a phone
     * build without `TS_API_BASE_URL` talks to it (`src/app/native/config.ts`), which is the host
     * the JS SDK then reads; and the host is the one the build was made with, while JS follows
     * the server the app is pointed at when it starts, which only a develop build can change.
     */
    fun environment(host: String?): String {
        var name = host?.trim()?.lowercase().orEmpty().ifEmpty { PRODUCT_HOST }
        if (!name.startsWith("[")) name = name.substringBefore(':')
        return when {
            name == "localhost" || name.endsWith(".local") || name.startsWith("[") -> "development"
            name.all { it.isDigit() || it == '.' } -> "development"
            name == PRODUCT_HOST || name == WEB_HOST -> "production"
            else -> name.substringBefore('.')
        }
    }

    private val environmentName = Regex("^[a-z0-9-]{1,64}$")
    private val platforms = setOf("java", "javascript", "native")
    private val className = Regex("^[A-Za-z_$][A-Za-z0-9_$.]{0,200}$")
    // JVM method names as compilers and R8 write them: identifiers, `<init>`, `<clinit>`, and the
    // `$` and `-` forms of lambdas, accessors and mangled Kotlin names. Nothing with a space,
    // `@` or quote, which a frame could use to carry text past the scrub.
    private val methodName = Regex("^[A-Za-z_$<][A-Za-z0-9_$<>-]{0,200}$")
    private val jvmFileName = Regex("^[A-Za-z0-9_$.-]{1,200}$")
    private val imageUuid = Regex("^[0-9A-Fa-f-]{1,64}$")
    private val jsFiles = setOf("App.tsx", "api.ts", "sentry.ts", "index.ts", "VideoView.tsx", "VideoView.native.tsx", "MultiCamView.tsx", "StreamingScreen.native.tsx", "SentrySetup.kt", "MainActivity.kt", "index.android.bundle", "main.jsbundle")

    /**
     * A fresh event with only what Sentry needs to group a crash and read its trace: the release,
     * level, environment, platform, exception type and module, stack frames, and the ProGuard
     * image that names the mapping. No message, value, breadcrumb, user, tag, context or request.
     */
    fun scrub(event: SentryEvent): SentryEvent {
        val safe = SentryEvent(event.timestamp)
        safe.eventId = event.eventId
        safe.level = if (event.level == SentryLevel.FATAL) SentryLevel.FATAL else SentryLevel.ERROR
        safe.release = event.release?.takeIf { Regex("^app\\.teamstation\\.(app|cameraman)@[0-9][0-9A-Za-z.+_-]{0,63}$").matches(it) }
        safe.environment = event.environment?.takeIf { environmentName.matches(it) }
        // Sentry de-obfuscates ProGuard frames only on `java` events.
        safe.platform = event.platform?.takeIf { it in platforms }
        val source = event.exceptions?.lastOrNull()
        val exception = SentryException().apply {
            type = source?.type?.takeIf { className.matches(it) } ?: "Error"
            module = source?.module?.takeIf { className.matches(it) }
            value = "internal"
            stacktrace = SentryStackTrace(source?.stacktrace?.frames.orEmpty().mapNotNull(::frame).takeLast(32))
        }
        safe.exceptions = listOf(exception)
        val images = event.debugMeta?.images.orEmpty().mapNotNull { image ->
            val uuid = image.uuid
            if (image.type != "proguard" || uuid == null || !imageUuid.matches(uuid)) null
            else DebugImage().apply { type = "proguard"; this.uuid = uuid }
        }
        if (images.isNotEmpty()) safe.debugMeta = DebugMeta().apply { this.images = images }
        return safe
    }

    /**
     * A JVM frame (it has a module and a function) keeps its class, method, file and line, which
     * carry no user data and which Sentry needs to de-obfuscate it. A JS frame keeps its line and
     * column only in a known file.
     */
    private fun frame(frame: SentryStackFrame): SentryStackFrame? {
        val line = frame.lineno?.takeIf { it in 1..1_000_000 }
        val module = frame.module
        val function = frame.function
        if (module != null && function != null) {
            if (!className.matches(module) || !methodName.matches(function)) return null
            return SentryStackFrame().apply {
                this.module = module
                this.function = function
                filename = frame.filename?.takeIf { jvmFileName.matches(it) }
                lineno = line
            }
        }
        val file = frame.filename?.substringAfterLast('/')?.substringAfterLast('\\')
        val known = file in jsFiles || (file != null && Regex("^app-[A-Z0-9]{8}\\.js$").matches(file))
        if (!known || line == null) return null
        return SentryStackFrame().apply {
            filename = file; lineno = line
            colno = frame.colno?.takeIf { it in 0..100_000_000 }
        }
    }
}
