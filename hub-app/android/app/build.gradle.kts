plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    // google-services.json 由 Mac 在既有 Firebase 專案新增 com.hank.hub 後放入 app/ 才啟用下一行
    // id("com.google.gms.google-services")
}
android {
    namespace = "com.hank.hub"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.hank.hub"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
    }
    buildTypes { release { isMinifyEnabled = false } }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    implementation("androidx.core:core-ktx:1.12.0")
    implementation("androidx.activity:activity-ktx:1.8.2")
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-messaging-ktx")
}
