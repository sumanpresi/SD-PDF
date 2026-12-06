package com.sumanpresi.sdpdf;

import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;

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

    /**
     * Opens SD-PDF only when some browser can show it; otherwise explains why it can't (Chrome
     * turned off, no browser) instead of failing silently. Checked here, on the screen the icon
     * opens, so SD-PDF starts exactly as it did before this check existed.
     */
    @Override
    protected boolean shouldLaunchImmediately() {
        if (NoBrowser.browserAvailable(this)) return true;
        NoBrowser.explain(this);
        return false;
    }

    @Override
    protected TwaLauncher createTwaLauncher() {
        String chrome = installedChrome();
        return chrome != null ? new TwaLauncher(this, chrome) : super.createTwaLauncher();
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
