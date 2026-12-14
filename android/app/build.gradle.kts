plugins {
    id("com.android.application")
}

android {
    namespace = "com.sumanpresi.sdpdf"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.sumanpresi.sdpdf"
        minSdk = 24
        targetSdk = 35
        // Each GitHub Actions build gets a higher version number, so a new APK installs over the old one.
        // The app itself loads https://sd-pdf.vercel.app, so web fixes reach the APK without a rebuild.
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        versionName = "1.0." + (System.getenv("GITHUB_RUN_NUMBER") ?: "0")
    }

    // Permanent signing key, rebuilt by the workflow from the SDPDF_SIGNING_PASSPHRASE secret.
    // Same key every build, so new APKs install over the old app.
    val ksPassword = System.getenv("SDPDF_KEYSTORE_PASSWORD")
    if (!ksPassword.isNullOrEmpty() && rootProject.file("sdpdf-signing.p12").exists()) {
        signingConfigs {
            create("sdpdf") {
                storeFile = rootProject.file("sdpdf-signing.p12")
                storeType = "pkcs12"
                storePassword = ksPassword
                keyAlias = "sdpdf"
                keyPassword = ksPassword
            }
        }
    }

    buildTypes {
        // Signed with the permanent key above. No signing secrets are stored in this public repo.
        debug {
            // The published APK is this build; not debuggable, like a store release.
            isDebuggable = false
            isMinifyEnabled = false
            signingConfigs.findByName("sdpdf")?.let { signingConfig = it }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.5.0")
    implementation("androidx.core:core:1.13.1")
    testImplementation("junit:junit:4.13.2")
}
