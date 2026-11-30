package com.sumanpresi.sdpdf;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.widget.Toast;

import androidx.core.content.FileProvider;


import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;

/**
 * Receives "Open with SD-PDF" (ACTION_VIEW) and "Share to SD-PDF" (ACTION_SEND / SEND_MULTIPLE)
 * for PDFs and pictures from My Files, Gmail, WhatsApp, Drive…
 * Copies each file into SD-PDF's own cache and hands the copies to the web app as opened files
 * (window.launchQueue, see SdPdfLauncherActivity), so each one opens as a tab in SD-PDF.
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
            if (old != null) for (File f : old) if (System.currentTimeMillis() - f.lastModified() > 86_400_000L) deleteAll(f);
            for (Uri src : sources) {
                try {
                    String name = safeName(displayName(src, typeOf(src, in)));
                    // One folder per copy, so the file keeps its own name (SD-PDF shows it as the tab title).
                    File box = new File(dir, System.currentTimeMillis() + "_" + copies.size());
                    //noinspection ResultOfMethodCallIgnored
                    box.mkdirs();
                    File out = new File(box, name);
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
            // Opened as files (the web app's launchQueue), not as a Share: Chrome's share route
            // reached the web app with the file missing, on Chrome and on Samsung Internet alike.
            out.setAction(Intent.ACTION_VIEW);
            out.setData(Uri.parse(SdPdfLauncherActivity.START_URL + "&incoming=" + files.size()));
            out.putParcelableArrayListExtra(SdPdfLauncherActivity.EXTRA_FILES, files);
            ClipData clip = ClipData.newRawUri("file", files.get(0));
            for (int i = 1; i < files.size(); i++) clip.addItem(new ClipData.Item(files.get(i)));
            out.setClipData(clip);
            out.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        }
        // Own task straight away (as the launcher icon does), instead of opening inside WhatsApp.
        out.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(out);
        finish();
    }

    private static void deleteAll(File f) {
        File[] inner = f.listFiles();
        if (inner != null) for (File c : inner) deleteAll(c);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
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
