# R8 rules for the release build, on top of proguard-android-optimize.txt and
# the consumer rules each library ships in its AAR.

# Stack traces keep their line numbers; every class reports SourceFile, and
# the mapping restores the real name in Sentry and Play.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
