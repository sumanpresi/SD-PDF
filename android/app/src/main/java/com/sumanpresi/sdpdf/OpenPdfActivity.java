package com.sumanpresi.sdpdf;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.widget.Toast;

import androidx.browser.trusted.FileHandlingData;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;
import androidx.core.content.FileProvider;


import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;

/**
 * Receives "Open with SD-PDF" (ACTION_VIEW) and "Share to SD-PDF" (ACTION_SEND / SEND_MULTIPLE)
 * for PDFs and pictures from My Files, Gmail, WhatsApp, Drive…
 * Copies each file into SD-PDF's own cache and hands the copies to Chrome as files to open
 * (file handling), so each file opens as a tab in SD-PDF.
 *
 * The copy matters: WhatsApp and Gmail only lend their file to the app they hand it to, and
 * the loan ends when that screen closes. Passed straight on, Chrome could not read the file
 * any more, so SD-PDF opened without it.
 */
public class OpenPdfActivity extends Activity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        final Intent in = getIntent();
        final ArrayList<Uri> sources = new ArrayList<>();
        if (in != null && in.getData() != null) sources.add(in.getData());
        if (in != null) addStreams(in, sources);
        if (in != null && in.getClipData() != null) {
            ClipData cd = in.getClipData();
            for (int i = 0; i < cd.getItemCount(); i++) {
                Uri u = cd.getItemAt(i).getUri();
                if (u != null && !sources.contains(u)) sources.add(u);
            }
        }
        if (sources.isEmpty()) { openApp(null); return; }

        new Thread(() -> {
            ArrayList<Uri> copies = new ArrayList<>();
            File dir = new File(getCacheDir(), "shared");
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
            File[] old = dir.listFiles();
            if (old != null) for (File f : old) if (System.currentTimeMillis() - f.lastModified() > 86_400_000L) //noinspection ResultOfMethodCallIgnored
                f.delete();
            for (Uri src : sources) {
                try {
                    String name = safeName(displayName(src, typeOf(src, in)));
                    File out = new File(dir, System.currentTimeMillis() + "_" + name);
                    try (InputStream is = getContentResolver().openInputStream(src);
                         OutputStream os = new FileOutputStream(out)) {
                        if (is == null) continue;
                        byte[] buf = new byte[64 * 1024];
                        int n;
                        while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
                    }
                    copies.add(FileProvider.getUriForFile(this, getPackageName() + ".files", out));
                } catch (Exception e) {
                    // skip files that cannot be read
                }
            }
            runOnUiThread(() -> {
                if (copies.isEmpty()) Toast.makeText(this, "SD-PDF could not read that file", Toast.LENGTH_LONG).show();
                openApp(copies);
            });
        }).start();
    }

    private void openApp(ArrayList<Uri> files) {
        Intent out = new Intent(this, SdPdfLauncherActivity.class);
        if (files != null && !files.isEmpty()) {
            // Hand the copies to Chrome as files to open (Android "file handling", the same way
            // Acrobat opens a file it is given). Chrome reads them straight from SD-PDF's own
            // storage and gives them to the web app (window.launchQueue). This replaces passing
            // them through the share target, which could arrive empty for some files.
            out.setAction(Intent.ACTION_VIEW);
            out.setDataAndType(files.get(0), typeForName(files.get(0)));
            out.putExtra(TrustedWebActivityIntentBuilder.EXTRA_FILE_HANDLING_DATA,
                    new FileHandlingData(files).toBundle());
            ClipData clip = ClipData.newRawUri("file", files.get(0));
            for (int i = 1; i < files.size(); i++) clip.addItem(new ClipData.Item(files.get(i)));
            out.setClipData(clip);
            out.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            // Also let Chrome itself read the copies, whichever Chrome opens the app.
            for (String pkg : new String[]{"com.android.chrome", "com.chrome.beta"}) {
                for (Uri u : files) {
                    try {
                        grantUriPermission(pkg, u, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    } catch (RuntimeException ignored) { }
                }
            }
        }
        // Own task straight away (as the launcher icon does), instead of opening inside WhatsApp.
        out.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(out);
        finish();
    }

    private static String typeForName(Uri u) {
        String n = String.valueOf(u.getLastPathSegment()).toLowerCase();
        if (n.endsWith(".pdf")) return "application/pdf";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".webp")) return "image/webp";
        if (n.endsWith(".gif")) return "image/gif";
        if (n.endsWith(".heic")) return "image/heic";
        if (n.endsWith(".heif")) return "image/heif";
        if (n.endsWith(".bmp")) return "image/bmp";
        return "image/jpeg";
    }

    /** Files attached to a Share (EXTRA_STREAM: one Uri for SEND, a list for SEND_MULTIPLE). */
    @SuppressWarnings("deprecation")
    private static void addStreams(Intent in, ArrayList<Uri> sources) {
        try {
            if (Intent.ACTION_SEND.equals(in.getAction())) {
                Object one = in.getParcelableExtra(Intent.EXTRA_STREAM);
                if (one instanceof Uri && !sources.contains(one)) sources.add((Uri) one);
            } else if (Intent.ACTION_SEND_MULTIPLE.equals(in.getAction())) {
                ArrayList<Uri> many = in.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (many != null) for (Uri u : many) if (u != null && !sources.contains(u)) sources.add(u);
            }
        } catch (RuntimeException ignored) { }
    }

    private String typeOf(Uri uri, Intent in) {
        String t = null;
        try { t = getContentResolver().getType(uri); } catch (Exception ignored) { }
        if ((t == null || t.isEmpty() || "application/octet-stream".equals(t)) && in != null) t = in.getType();
        return t == null ? "" : t.toLowerCase();
    }

    private String displayName(Uri uri, String type) {
        String name = null;
        if ("content".equals(uri.getScheme())) {
            try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst()) name = c.getString(0);
            } catch (Exception ignored) { }
        }
        if (name == null) name = uri.getLastPathSegment();
        if (name == null || name.isEmpty()) name = type.startsWith("image/") ? "picture" : "document";
        // The copy's extension sets the type the web app receives, so it must match the content.
        String ext = extensionFor(type, name);
        if (!name.toLowerCase().endsWith(ext)) name = name + ext;
        return name;
    }

    private static String extensionFor(String type, String name) {
        String lower = name.toLowerCase();
        if (type.startsWith("image/")) {
            for (String e : new String[]{".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif", ".bmp"})
                if (lower.endsWith(e)) return e;
            switch (type) {
                case "image/png": return ".png";
                case "image/webp": return ".webp";
                case "image/gif": return ".gif";
                case "image/heic": return ".heic";
                case "image/heif": return ".heif";
                default: return ".jpg";
            }
        }
        return ".pdf";
    }

    private static String safeName(String n) {
        String s = n.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
        return s.length() > 120 ? s.substring(s.length() - 120) : s;
    }
}
