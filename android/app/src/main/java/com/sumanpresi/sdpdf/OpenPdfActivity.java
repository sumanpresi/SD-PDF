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

import com.google.androidbrowserhelper.trusted.LauncherActivity;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;

/**
 * Receives "Open with SD-PDF" (ACTION_VIEW) for PDFs from My Files, Gmail, WhatsApp, Drive…
 * Copies the file into SD-PDF's own cache and hands it to the web app through its share
 * target (the same path the Share menu uses), so the PDF opens as a tab in SD-PDF.
 */
public class OpenPdfActivity extends Activity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        final Intent in = getIntent();
        final ArrayList<Uri> sources = new ArrayList<>();
        if (in != null && in.getData() != null) sources.add(in.getData());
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
                    String name = safeName(displayName(src));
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
        Intent out = new Intent(this, LauncherActivity.class);
        if (files != null && !files.isEmpty()) {
            if (files.size() == 1) {
                out.setAction(Intent.ACTION_SEND);
                out.putExtra(Intent.EXTRA_STREAM, files.get(0));
            } else {
                out.setAction(Intent.ACTION_SEND_MULTIPLE);
                out.putParcelableArrayListExtra(Intent.EXTRA_STREAM, files);
            }
            out.setType("application/pdf");
            ClipData clip = ClipData.newRawUri("file", files.get(0));
            for (int i = 1; i < files.size(); i++) clip.addItem(new ClipData.Item(files.get(i)));
            out.setClipData(clip);
            out.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        }
        startActivity(out);
        finish();
    }

    private String displayName(Uri uri) {
        String name = null;
        if ("content".equals(uri.getScheme())) {
            try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst()) name = c.getString(0);
            } catch (Exception ignored) { }
        }
        if (name == null) name = uri.getLastPathSegment();
        if (name == null || name.isEmpty()) name = "document.pdf";
        if (!name.toLowerCase().endsWith(".pdf")) name = name + ".pdf";
        return name;
    }

    private static String safeName(String n) {
        String s = n.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
        return s.length() > 120 ? s.substring(s.length() - 120) : s;
    }
}
