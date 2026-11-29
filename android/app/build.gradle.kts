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
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        versionName = "1.0." + (System.getenv("GITHUB_RUN_NUMBER") ?: "0")
    }

    buildTypes {
        // The build server signs with its own debug key (kept between builds by the
        // workflow's cache). No signing secrets are stored in this public repo.
        debug {
            isMinifyEnabled = false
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
}
