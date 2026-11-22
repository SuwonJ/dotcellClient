plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}
android {
    namespace = "com.dotcell.demo"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.dotcell.demo"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1-demo"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    implementation("com.google.android.material:material:1.14.0")
    implementation("androidx.appcompat:appcompat:1.8.0")
    implementation("androidx.activity:activity-ktx:1.12.4")
    implementation("com.google.mlkit:text-recognition-korean:16.0.1")
}
