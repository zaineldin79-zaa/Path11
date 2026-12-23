# Keep serialization classes and domain models intact
-keepattributes *Annotation*, Signature
-keepclassmembers class kotlinx.serialization.json.** { *; }
