package com.sumanpresi.sdpdf;

import android.app.Activity;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;
import android.widget.Toast;

import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsCallback;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsServiceConnection;
import androidx.browser.customtabs.CustomTabsSession;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.io.InputStream;
import java.util.ArrayList;

/**
 * Opens files from WhatsApp, Gmail, My Files… in SD-PDF by reading them here, in the app, and
 * sending their bytes to the web page over Chrome's postMessage channel for Trusted Web
 * Activities (Chrome 115+). Chrome itself never has to read the file.
 *
 * Both Chrome routes tried before failed on the phone: the share target delivered an empty file
 * ("The shared file did not arrive"), and file handling (launchQueue) is not supported by Chrome
 * on Android. Reading natively is what Acrobat does.
 *
 * Steps: bind to Chrome, open the page with our own session, wait for the page to load, open the
 * message channel, wait for the page to say it is ready, then send each file in small pieces.
 * A short foreground notification keeps the app awake while a large file is being sent.
 *
 * Only OpenPdfActivity starts this screen. The home-screen icon does not use it.
 */
public class OpenFileTwaActivity extends Activity {
    static final String EXTRA_FILES = "com.sumanpresi.sdpdf.FILES";
    private static final String TAG = "SdPdfOpenFile";
    private static final Uri ORIGIN = Uri.parse("https://sd-pdf.vercel.app");
    private static final Uri START_URL = Uri.parse("https://sd-pdf.vercel.app/?nativefile=1");
    private static final String[] CHROMES = {"com.android.chrome", "com.chrome.beta"};
    /** Raw bytes per message. Base64 makes it 4/3 larger, and Java strings use 2 bytes a char,
     *  so each message stays near 430 KB, well under Android's 1 MB limit for one call. */
    private static final int CHUNK = 160 * 1024;
    private static final long GIVE_UP_MS = 45_000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private ArrayList<Uri> files;
    private CustomTabsServiceConnection connection;
    private CustomTabsSession session;
    private boolean channelRequested, sending, done;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) { finish(); return; }
        files = filesFrom(getIntent());
        String chrome = installedChrome();
        if (files.isEmpty() || chrome == null) { openPlain(files.isEmpty() ? null : "SD-PDF needs Google Chrome to open files"); return; }

        TransferService.start(this);
        main.postDelayed(() -> giveUp("SD-PDF could not receive the file. Please update Google Chrome and try again."), GIVE_UP_MS);

        connection = new CustomTabsServiceConnection() {
            @Override
            public void onCustomTabsServiceConnected(ComponentName name, CustomTabsClient client) {
                if (done) return;
                try {
                    client.warmup(0L);
                    session = client.newSession(callback);
                    if (session == null) { giveUp("SD-PDF could not connect to Chrome."); return; }
                    int brand = ContextCompat.getColor(OpenFileTwaActivity.this, R.color.brand);
                    new TrustedWebActivityIntentBuilder(START_URL)
                            .setDefaultColorSchemeParams(new CustomTabColorSchemeParams.Builder()
                                    .setToolbarColor(brand).setNavigationBarColor(0xFFFFFFFF).build())
                            .build(session)
                            .launchTrustedWebActivity(OpenFileTwaActivity.this);
                } catch (RuntimeException e) {
                    Log.w(TAG, "launch failed", e);
                    giveUp("SD-PDF could not open Chrome.");
                }
            }

            @Override
            public void onServiceDisconnected(ComponentName name) { session = null; }
        };
        if (!CustomTabsClient.bindCustomTabsService(this, chrome, connection)) {
            connection = null;
            openPlain("SD-PDF could not connect to Chrome.");
        }
    }

    private final CustomTabsCallback callback = new CustomTabsCallback() {
        @Override
        public void onNavigationEvent(int navigationEvent, Bundle extras) {
            if (navigationEvent != NAVIGATION_FINISHED || channelRequested || session == null) return;
            channelRequested = true;
            // The one-argument form names the origin the app speaks as (validated through
            // use_as_origin in assetlinks.json); messages go to the page that just loaded. The
            // newer three-argument form needs a newer androidx.browser than 1.0.19's build uses.
            boolean ok = session.requestPostMessageChannel(ORIGIN);
            Log.d(TAG, "requested message channel: " + ok);
            if (!ok) main.post(() -> giveUp("SD-PDF could not pass the file to the page. Please update Google Chrome."));
        }

        @Override
        public void onMessageChannelReady(Bundle extras) {
            // The page answers {"t":"ready"} once it has loaded its saved work and the PDF engine.
            Log.i(TAG, "message channel ready");
            post(json("t", "hello"));
        }

        @Override
        public void onPostMessage(String message, Bundle extras) {
            String t = "";
            try { t = new JSONObject(message).optString("t"); } catch (Exception ignored) { }
            Log.i(TAG, "page says " + t);
            if ("ready".equals(t) && !sending) {
                sending = true;
                new Thread(OpenFileTwaActivity.this::sendAll, "sdpdf-send").start();
            } else if ("ok".equals(t)) {
                main.post(OpenFileTwaActivity.this::finishQuietly);
            }
        }
    };

    /** Sends every file, piece by piece. Runs off the main thread. */
    private void sendAll() {
        try {
            for (int i = 0; i < files.size(); i++) {
                Uri u = files.get(i);
                String name = nameOf(u);
                long size = sizeOf(u);
                int pieces = (int) Math.max(1, (size + CHUNK - 1) / CHUNK);
                JSONObject head = new JSONObject();
                head.put("t", "file"); head.put("i", i); head.put("name", name);
                head.put("mime", mimeOf(name)); head.put("size", size); head.put("n", pieces);
                if (!post(head.toString())) throw new IllegalStateException("channel closed");
                try (InputStream in = getContentResolver().openInputStream(u)) {
                    if (in == null) throw new IllegalStateException("unreadable");
                    byte[] buf = new byte[CHUNK];
                    int k = 0;
                    while (true) {
                        int filled = 0, n;
                        while (filled < CHUNK && (n = in.read(buf, filled, CHUNK - filled)) > 0) filled += n;
                        if (filled == 0) break;
                        JSONObject piece = new JSONObject();
                        piece.put("t", "chunk"); piece.put("i", i); piece.put("k", k++);
                        piece.put("d", Base64.encodeToString(buf, 0, filled, Base64.NO_WRAP));
                        if (!post(piece.toString())) throw new IllegalStateException("channel closed");
                        if (filled < CHUNK) break;
                    }
                }
            }
            Log.i(TAG, "sent " + files.size() + " file(s)");
            JSONObject end = new JSONObject();
            end.put("t", "done"); end.put("count", files.size());
            post(end.toString());
            // The page replies "ok"; if that reply is lost, finish anyway a little later.
            main.postDelayed(this::finishQuietly, 8_000);
        } catch (Exception e) {
            Log.w(TAG, "send failed", e);
            main.post(() -> giveUp("SD-PDF could not pass the file to the page. Please open it again."));
        }
    }

    private boolean post(String msg) {
        CustomTabsSession s = session;
        if (s == null) return false;
        int r = s.postMessage(msg, null);
        return r == CustomTabsService_RESULT_SUCCESS;
    }
    /** CustomTabsService.RESULT_SUCCESS (0), written out to avoid importing the service class. */
    private static final int CustomTabsService_RESULT_SUCCESS = 0;

    private void giveUp(String why) {
        if (done) return;
        Log.w(TAG, "gave up: " + why);
        if (why != null) Toast.makeText(getApplicationContext(), why, Toast.LENGTH_LONG).show();
        finishQuietly();
    }

    private void finishQuietly() {
        if (done) return;
        done = true;
        main.removeCallbacksAndMessages(null);
        finish();
    }

    /** No Chrome or nothing to send: still open SD-PDF, just without the file. */
    private void openPlain(String why) {
        if (why != null) Toast.makeText(getApplicationContext(), why, Toast.LENGTH_LONG).show();
        Intent i = new Intent(this, SdPdfLauncherActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { startActivity(i); } catch (RuntimeException ignored) { }
        done = true;
        finish();
    }

    /** Back from the page before the transfer finished: close, so this see-through screen never
     *  sits over WhatsApp catching taps. */
    @Override
    protected void onRestart() {
        super.onRestart();
        finishQuietly();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        done = true;
        main.removeCallbacksAndMessages(null);
        if (connection != null) { try { unbindService(connection); } catch (RuntimeException ignored) { } }
        TransferService.stop(this);
    }

    private static String json(String k, String v) {
        try { return new JSONObject().put(k, v).toString(); } catch (Exception e) { return "{}"; }
    }

    /** The copy is named "<time>_<original name>" by OpenPdfActivity; show the original name. */
    private String nameOf(Uri u) {
        String name = null;
        try (Cursor c = getContentResolver().query(u, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Exception ignored) { }
        if (name == null) name = String.valueOf(u.getLastPathSegment());
        return name.replaceFirst("^\\d+_", "");
    }

    private long sizeOf(Uri u) {
        try (Cursor c = getContentResolver().query(u, new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getLong(0);
        } catch (Exception ignored) { }
        return 0;
    }

    private static String mimeOf(String name) {
        String n = name.toLowerCase();
        if (n.endsWith(".pdf")) return "application/pdf";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".webp")) return "image/webp";
        if (n.endsWith(".gif")) return "image/gif";
        if (n.endsWith(".bmp")) return "image/bmp";
        if (n.endsWith(".avif")) return "image/avif";
        return n.endsWith(".jpg") || n.endsWith(".jpeg") ? "image/jpeg" : "application/octet-stream";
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
