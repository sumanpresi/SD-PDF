package com.sumanpresi.sdpdf;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;

/**
 * First screen when SD-PDF is opened (icon, links). SD-PDF runs in the browser (Chrome), so this
 * checks that a browser can open it before handing over. If none can (Chrome turned off and no
 * other browser), it says so and offers to turn Chrome on or get it, instead of failing silently.
 * Otherwise it opens the real screen with the same intent (same link, same flags) and closes.
 */
public class StartActivity extends Activity {
    private static final String CHROME = "com.android.chrome";

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (browserAvailable()) {
            Intent go = new Intent(getIntent()).setClass(this, SdPdfLauncherActivity.class);
            startActivity(go);
            finish();
            overridePendingTransition(0, 0);
            return;
        }
        boolean chromeOff = chromeInstalledButOff();
        AlertDialog.Builder b = new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("A web browser is needed")
                .setMessage(chromeOff
                        ? "SD-PDF opens in Chrome, which is turned off on this phone. Turn it on in Settings, then open SD-PDF again."
                        : "SD-PDF opens in a web browser, and none is available on this phone. Install or turn on Chrome, then open SD-PDF again.")
                .setNegativeButton("Close", (d, w) -> finish())
                .setOnCancelListener(d -> finish());
        if (chromeOff) {
            b.setPositiveButton("Open Chrome settings", (d, w) -> {
                tryStart(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + CHROME)));
                finish();
            });
        } else {
            b.setPositiveButton("Get Chrome", (d, w) -> {
                if (!tryStart(new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + CHROME)))) {
                    tryStart(new Intent(Settings.ACTION_SETTINGS));
                }
                finish();
            });
        }
        b.show();
    }

    /** Some app can open an https link (Chrome, Samsung Internet, any other browser). */
    private boolean browserAvailable() {
        Intent web = new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com/")).addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            return !getPackageManager().queryIntentActivities(web, PackageManager.MATCH_DEFAULT_ONLY).isEmpty()
                    || !getPackageManager().queryIntentActivities(web, 0).isEmpty();
        } catch (RuntimeException e) {
            return true; // when in doubt, hand over as before
        }
    }

    private boolean chromeInstalledButOff() {
        try {
            ApplicationInfo info = getPackageManager().getApplicationInfo(CHROME, 0);
            return !info.enabled;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    private boolean tryStart(Intent i) {
        try {
            startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return true;
        } catch (ActivityNotFoundException | SecurityException e) {
            return false;
        }
    }
}
