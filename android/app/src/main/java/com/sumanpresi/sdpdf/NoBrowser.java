package com.sumanpresi.sdpdf;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.provider.Settings;

/**
 * SD-PDF runs in the browser (Chrome). {@link SdPdfLauncherActivity} asks this before opening it:
 * if no browser can (Chrome turned off and no other browser), it says so and offers to turn
 * Chrome on or get it, instead of failing silently.
 */
final class NoBrowser {
    private static final String CHROME = "com.android.chrome";

    private NoBrowser() {}

    /** Some app can open an https link (Chrome, Samsung Internet, any other browser). */
    static boolean browserAvailable(Activity a) {
        Intent web = new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com/")).addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            return !a.getPackageManager().queryIntentActivities(web, PackageManager.MATCH_DEFAULT_ONLY).isEmpty()
                    || !a.getPackageManager().queryIntentActivities(web, 0).isEmpty();
        } catch (RuntimeException e) {
            return true; // when in doubt, open SD-PDF as before
        }
    }

    /** Explains that a browser is needed; closes {@code a} when the message is dismissed. */
    static void explain(Activity a) {
        boolean chromeOff = chromeInstalledButOff(a);
        AlertDialog.Builder b = new AlertDialog.Builder(a, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("A web browser is needed")
                .setMessage(chromeOff
                        ? "SD-PDF opens in Chrome, which is turned off on this phone. Turn it on in Settings, then open SD-PDF again."
                        : "SD-PDF opens in a web browser, and none is available on this phone. Install or turn on Chrome, then open SD-PDF again.")
                .setNegativeButton("Close", (d, w) -> a.finish())
                .setOnCancelListener(d -> a.finish());
        if (chromeOff) {
            b.setPositiveButton("Open Chrome settings", (d, w) -> {
                tryStart(a, new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + CHROME)));
                a.finish();
            });
        } else {
            b.setPositiveButton("Get Chrome", (d, w) -> {
                if (!tryStart(a, new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + CHROME)))) {
                    tryStart(a, new Intent(Settings.ACTION_SETTINGS));
                }
                a.finish();
            });
        }
        b.show();
    }

    private static boolean chromeInstalledButOff(Activity a) {
        try {
            ApplicationInfo info = a.getPackageManager().getApplicationInfo(CHROME, 0);
            return !info.enabled;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    private static boolean tryStart(Activity a, Intent i) {
        try {
            a.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            return false;
        }
    }
}
