package com.sumanpresi.sdpdf;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

/**
 * "Open PDF" inside the app: the web page opens sdpdf://pick, and this screen lists the phone's
 * file apps (FoldFiles, My Files, Files…) instead of Chrome's Camera / Files chooser. The chosen PDFs open in SD-PDF the same way "Open with" does.
 */
public class PickPdfActivity extends Activity {
    private static final int PICK = 1;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) return;   // picker already showing (e.g. after fold/unfold)

        // Every file app that can hand over a PDF: FoldFiles, My Files, Files, Drive…
        Intent pick = new Intent(Intent.ACTION_GET_CONTENT)
                .setType("application/pdf")
                .addCategory(Intent.CATEGORY_OPENABLE)
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try {
            startActivityForResult(Intent.createChooser(pick, "Open PDF from"), PICK);
        } catch (Exception e) {
            try {
                startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT)
                        .setType("application/pdf").addCategory(Intent.CATEGORY_OPENABLE)
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), PICK);
            } catch (Exception e2) {
                finish();
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != PICK || resultCode != RESULT_OK || data == null) { finish(); return; }
        Intent open = new Intent(this, OpenPdfActivity.class).setAction(Intent.ACTION_VIEW);
        ClipData picked = data.getClipData();
        Uri first = data.getData();
        if (first == null && picked != null && picked.getItemCount() > 0) first = picked.getItemAt(0).getUri();
        if (first == null) { finish(); return; }
        open.setDataAndType(first, "application/pdf");
        if (picked != null) open.setClipData(picked);
        open.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivity(open);
        finish();
    }
}
