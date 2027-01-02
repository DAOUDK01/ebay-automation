package com.partsbazar360.hub_app

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.print.PrintAttributes
import android.print.PrintManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugins.webviewflutter.WebViewFlutterAndroidExternalApi

/** What the app needs from Android itself: the dialer, and printing and choosing files for the website's pages. */
class MainActivity : FlutterActivity() {
    private val pickFiles = 7301
    private var picking: MethodChannel.Result? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "hub/web").setMethodCallHandler { call, result ->
            when (call.method) {
                "print" -> {
                    val id = (call.argument<Number>("view"))?.toLong() ?: -1L
                    val view = WebViewFlutterAndroidExternalApi.getWebView(flutterEngine, id)
                    if (view == null) {
                        result.error("no_view", "The page is closed", null)
                    } else {
                        val name = call.argument<String>("name") ?: "Document"
                        val printer = getSystemService(Context.PRINT_SERVICE) as PrintManager
                        printer.print(name, view.createPrintDocumentAdapter(name), PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build())
                        result.success(null)
                    }
                }
                "files" -> {
                    picking?.success(emptyList<String>())
                    picking = result
                    val ask = Intent(Intent.ACTION_GET_CONTENT)
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("*/*")
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, call.argument<Boolean>("many") ?: false)
                    try {
                        startActivityForResult(ask, pickFiles)
                    } catch (e: Exception) {
                        picking = null
                        result.success(emptyList<String>())
                    }
                }
                "dial" -> try {
                    startActivity(Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", call.arguments as String, null)))
                    result.success(true)
                } catch (e: Exception) {
                    result.success(false)
                }
                // the notification that says the location is shared
                "notify" -> {
                    if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                        requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7302)
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != pickFiles) {
            @Suppress("DEPRECATION")
            super.onActivityResult(requestCode, resultCode, data)
            return
        }
        val found = mutableListOf<Uri>()
        if (resultCode == RESULT_OK && data != null) {
            val many = data.clipData
            if (many != null) for (i in 0 until many.itemCount) found.add(many.getItemAt(i).uri)
            else data.data?.let { found.add(it) }
        }
        picking?.success(found.map { it.toString() })
        picking = null
    }
}
