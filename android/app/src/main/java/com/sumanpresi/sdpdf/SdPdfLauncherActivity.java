package com.sumanpresi.sdpdf;

import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.util.Log;

import androidx.annotation.NonNull;

import com.google.androidbrowserhelper.trusted.LauncherActivity;
import com.google.androidbrowserhelper.trusted.TwaLauncher;

import java.util.List;

/**
 * Opens https://sd-pdf.vercel.app full-screen, preferring Google Chrome.
 *
 * By default the app opened in the phone's default browser. On Samsung phones that is Samsung
 * Internet, which opens the site but drops files handed over from other apps: a PDF shared or
 * opened from WhatsApp arrived empty. Chrome passes the file through, and Google sign-in, Drive
 * and offline mode are built and tested against it. If Chrome is missing or turned off, the
 * default browser is used as before.
 */
public class SdPdfLauncherActivity extends LauncherActivity {
    private static final String[] PREFERRED = {"com.android.chrome", "com.chrome.beta"};

    @Override
    protected TwaLauncher createTwaLauncher() {
        String chrome = installedChrome();
        return chrome != null ? new TwaLauncher(this, chrome) : super.createTwaLauncher();
    }

    /**
     * Files come to this screen only from OpenPdfActivity, as copies in SD-PDF's own storage
     * (authority "<package>.files"), after it has read them from the sending app. Those copies are
     * trusted; any other content URI goes through the library's normal check.
     */
    @Override
    protected boolean isTrustedContentUri(Uri uri) {
        if (uri != null && "content".equalsIgnoreCase(uri.getScheme())
                && (getPackageName() + ".files").equals(uri.getAuthority())) return true;
        return super.isTrustedContentUri(uri);
    }

    /**
     * The browser library (2.7.x) throws a SecurityException here in debuggable builds whenever it
     * drops an untrusted link or file, which closed the whole app with "SD-PDF has a bug". The
     * untrusted data is still dropped by the library before this is called; here it is only logged,
     * so the app keeps opening normally.
     */
    @Override
    protected void reportRejection(@NonNull String message, @NonNull RejectionOutcome outcome) {
        Log.w("SdPdfLauncher", outcome + ": " + message);
    }

    private String installedChrome() {
        PackageManager pm = getPackageManager();
        for (String pkg : PREFERRED) {
            try {
                ApplicationInfo info = pm.getApplicationInfo(pkg, 0);
                if (!info.enabled) continue;
                // Must offer Custom Tabs (the service a Trusted Web Activity runs on).
                Intent service = new Intent("android.support.customtabs.action.CustomTabsService").setPackage(pkg);
                List<ResolveInfo> found = pm.queryIntentServices(service, 0);
                if (found != null && !found.isEmpty()) return pkg;
            } catch (PackageManager.NameNotFoundException ignored) {
            } catch (RuntimeException ignored) { }
        }
        return null;
    }
}
