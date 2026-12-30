# R8 rules for the release build, on top of proguard-android-optimize.txt and
# the consumer rules each library ships in its AAR.

# Stack traces keep their line numbers; every class reports SourceFile, and
# the mapping restores the real name in Sentry and Play.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# Expo builds a module's native view by looking up its constructor by
# reflection (ViewDefinitionBuilder.createViewFactory). Expo's consumer rules
# keep those constructors only for ExpoView subclasses, and expo-gl's GLView
# (Full game scoring's canvas) extends TextureView, so R8 removed it.
-keepclassmembers class expo.modules.gl.GLView {
  public <init>(android.content.Context, expo.modules.kotlin.AppContext);
}

# expo-gl's C++ calls GLContext.flush() through JNI by name
# (EXGLJniApi.cpp, GetMethodID(..., "flush", "()V")), which R8 cannot see.
-keepclassmembers class expo.modules.gl.GLContext {
  public void flush();
}

# Probe only: readable stacks.
-keepnames class com.facebook.react.views.textinput.** { *; }
-keepnames class com.facebook.react.fabric.** { *; }
-keepnames class app.teamstation.app.textinput.** { *; }
