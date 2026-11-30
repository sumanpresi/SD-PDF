plugins {
    id("com.android.application")
}

android {
    namespace = "com.sumanpresi.sdpdf"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.sumanpresi.sdpdf"
        minSdk = 24
        targetSdk = 35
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
    // 1.9 adds Trusted Web Activity file handling (FileHandlingData), used to open shared PDFs.
    implementation("androidx.browser:browser:1.9.0")
    // Lines up the old kotlin-stdlib-jdk7/jdk8 pieces with the newer stdlib (else: duplicate classes).
    implementation(platform("org.jetbrains.kotlin:kotlin-bom:1.8.22"))
    implementation("androidx.core:core:1.13.1")
}
