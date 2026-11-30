package com.sumanpresi.sdpdf;

import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;

import androidx.annotation.Nullable;
import androidx.browser.customtabs.CustomTabsCallback;
import androidx.browser.trusted.FileHandlingData;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;

import com.google.androidbrowserhelper.trusted.LauncherActivity;
import com.google.androidbrowserhelper.trusted.TwaLauncher;
import com.google.androidbrowserhelper.trusted.splashscreens.SplashScreenStrategy;

import java.util.ArrayList;
import java.util.List;

/**
 * Opens https://sd-pdf.vercel.app full-screen, preferring Google Chrome, and hands it the files
 * that OpenPdfActivity copied (a PDF opened or shared from WhatsApp, Gmail, My Files…).
 *
 * The files go to Chrome as "opened files" (Trusted Web Activity file handling): the web app
 * receives them through window.launchQueue, the same way an installed web app opens a file.
 * They used to go as a Share (a POST to /share-target), but on the phone that request reached the
 * web app with no file in it, in Chrome as well as in Samsung Internet.
 *
 * Chrome is preferred because Samsung Internet drops files handed over from other apps, and
 * Google sign-in, Drive and offline mode are built and tested against Chrome. If Chrome is
 * missing or turned off, the default browser is used.
 */
public class SdPdfLauncherActivity extends LauncherActivity {
    static final String START_URL = "https://sd-pdf.vercel.app/?native=1";
    /** Content URIs from this app's own FileProvider, put here by OpenPdfActivity. */
    static final String EXTRA_FILES = "com.sumanpresi.sdpdf.extra.FILES";

    private static final String[] PREFERRED = {"com.android.chrome", "com.chrome.beta"};

    @Override
    protected TwaLauncher createTwaLauncher() {
        final String chrome = installedChrome();
        final ArrayList<Uri> files = ownFiles();
        if (files.isEmpty()) {
            return chrome != null ? new TwaLauncher(this, chrome) : super.createTwaLauncher();
        }
        return new TwaLauncher(this, chrome) {
            @Override
            public void launch(TrustedWebActivityIntentBuilder twaBuilder,
                               CustomTabsCallback customTabsCallback,
                               @Nullable SplashScreenStrategy splashScreenStrategy,
                               @Nullable Runnable completionCallback,
                               FallbackStrategy fallbackStrategy) {
                twaBuilder.setFileHandlingData(new FileHandlingData(files));
                // Let the browser read the copies (also done by the TWA library; harmless twice).
                String browser = getProviderPackage();
                if (browser != null) {
                    for (Uri u : files) {
                        try {
                            grantUriPermission(browser, u, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        } catch (RuntimeException ignored) { }
                    }
                }
                super.launch(twaBuilder, customTabsCallback, splashScreenStrategy,
                        completionCallback, fallbackStrategy);
            }
        };
    }

    /**
     * Files to open, accepted only when OpenPdfActivity started this screen directly (the
     * exported alias is skipped) and only from SD-PDF's own FileProvider.
     */
    @SuppressWarnings("deprecation")
    private ArrayList<Uri> ownFiles() {
        ArrayList<Uri> out = new ArrayList<>();
        Intent in = getIntent();
        if (in == null) return out;
        ComponentName self = new ComponentName(this, SdPdfLauncherActivity.class);
        if (!self.equals(getComponentName())) return out;
        String authority = getPackageName() + ".files";
        try {
            ArrayList<Uri> list = in.getParcelableArrayListExtra(EXTRA_FILES);
            if (list != null) {
                for (Uri u : list) {
                    if (u != null && "content".equals(u.getScheme()) && authority.equals(u.getAuthority())) {
                        out.add(u);
                    }
                }
            }
        } catch (RuntimeException ignored) { }
        return out;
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
