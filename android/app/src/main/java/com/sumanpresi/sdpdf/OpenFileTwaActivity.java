package com.sumanpresi.sdpdf;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;

import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsCallback;
import androidx.browser.customtabs.CustomTabsSession;
import androidx.browser.trusted.TrustedWebActivityIntent;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;
import androidx.core.content.ContextCompat;

import com.google.androidbrowserhelper.trusted.TwaLauncher;

import java.util.ArrayList;

/**
 * Opens SD-PDF in Chrome with files attached the way Chrome's own "Open with" works (file
 * handling): Chrome reads each copy from SD-PDF's storage and gives it to the web page through
 * window.launchQueue. The share-target route this replaces POSTed the file through the page's
 * service worker, and on the phone the file arrived empty ("The shared file did not arrive").
 *
 * Only OpenPdfActivity starts this screen, in SD-PDF's own task, with copies it has already made.
 * The home-screen icon does not use it, so opening the app is unaffected if this ever fails.
 */
public class OpenFileTwaActivity extends Activity {
    static final String EXTRA_FILES = "com.sumanpresi.sdpdf.FILES";
    private static final String START_URL = "https://sd-pdf.vercel.app/";
    private static final String[] CHROMES = {"com.android.chrome", "com.chrome.beta"};

    private TwaLauncher launcher;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) { finish(); return; }
        ArrayList<Uri> files = filesFrom(getIntent());
        if (files.isEmpty()) { openPlain(); return; }

        String chrome = installedChrome();
        for (String pkg : CHROMES) {
            for (Uri u : files) {
                try { grantUriPermission(pkg, u, Intent.FLAG_GRANT_READ_URI_PERMISSION); } catch (RuntimeException ignored) { }
            }
        }
        try {
            int brand = ContextCompat.getColor(this, R.color.brand);
            TrustedWebActivityIntentBuilder builder = new FileOpeningBuilder(Uri.parse(START_URL), files)
                    .setDefaultColorSchemeParams(new CustomTabColorSchemeParams.Builder()
                            .setToolbarColor(brand).setNavigationBarColor(0xFFFFFFFF).build());
            launcher = chrome != null ? new TwaLauncher(this, chrome) : new TwaLauncher(this);
            launcher.launch(builder, new CustomTabsCallback(), null, this::finish);
        } catch (RuntimeException e) {
            openPlain();
        }
    }

    /**
     * Adds the files to the launch the same way androidx.browser 1.9's setFileHandlingData() does
     * (same extra and bundle key). Written out here because that version needs a newer build
     * setup than the one SD-PDF 1.0.19 opens reliably with.
     */
    static final class FileOpeningBuilder extends TrustedWebActivityIntentBuilder {
        static final String EXTRA_FILE_HANDLING_DATA = "androidx.browser.trusted.extra.FILE_HANDLING_DATA";
        static final String KEY_URIS = "androidx.browser.trusted.KEY_URIS";
        private final ArrayList<Uri> files;

        FileOpeningBuilder(Uri url, ArrayList<Uri> files) {
            super(url);
            this.files = files;
        }

        @Override
        public TrustedWebActivityIntent build(CustomTabsSession session) {
            TrustedWebActivityIntent twa = super.build(session);
            Bundle data = new Bundle();
            data.putParcelableArrayList(KEY_URIS, new ArrayList<>(files));
            twa.getIntent().putExtra(EXTRA_FILE_HANDLING_DATA, data);
            twa.getIntent().addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            return twa;
        }
    }

    /** Something went wrong: still open SD-PDF, just without the file. */
    private void openPlain() {
        Intent i = new Intent(this, SdPdfLauncherActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { startActivity(i); } catch (RuntimeException ignored) { }
        finish();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (launcher != null) launcher.destroy();
    }

    @SuppressWarnings("deprecation")
    private static ArrayList<Uri> filesFrom(Intent in) {
        ArrayList<Uri> out = new ArrayList<>();
        if (in == null) return out;
        try {
            ArrayList<Uri> list = in.getParcelableArrayListExtra(EXTRA_FILES);
            if (list != null) for (Uri u : list) if (u != null) out.add(u);
        } catch (RuntimeException ignored) { }
        if (out.isEmpty() && in.getClipData() != null) {
            ClipData cd = in.getClipData();
            for (int i = 0; i < cd.getItemCount(); i++) if (cd.getItemAt(i).getUri() != null) out.add(cd.getItemAt(i).getUri());
        }
        return out;
    }

    private String installedChrome() {
        PackageManager pm = getPackageManager();
        for (String pkg : CHROMES) {
            try {
                ApplicationInfo info = pm.getApplicationInfo(pkg, 0);
                if (!info.enabled) continue;
                Intent service = new Intent("android.support.customtabs.action.CustomTabsService").setPackage(pkg);
                if (!pm.queryIntentServices(service, 0).isEmpty()) return pkg;
            } catch (PackageManager.NameNotFoundException ignored) {
            } catch (RuntimeException ignored) { }
        }
        return null;
    }
}
