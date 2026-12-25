package io.github.echo8134.zobrist.nightly

import android.app.Activity
import android.net.Uri
import android.provider.OpenableColumns
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.IOException
import kotlin.concurrent.thread

@InvokeArg
class PickedFile {
  lateinit var address: String
}

@InvokeArg
class PickedCopy {
  lateinit var address: String
  lateinit var path: String
}

/** Reads what the player picked. Android gives an address for it, which only its resolver knows. */
@TauriPlugin
class PickedFiles(private val activity: Activity) : Plugin(activity) {
  @Command
  fun name(invoke: Invoke) = answer(invoke) {
    val address = Uri.parse(invoke.parseArgs(PickedFile::class.java).address)
    val columns = arrayOf(OpenableColumns.DISPLAY_NAME)
    val name = activity.contentResolver.query(address, columns, null, null, null)?.use { row ->
      if (row.moveToFirst()) row.getString(0) else null
    }
    JSObject().put("name", name ?: "")
  }

  @Command
  fun copy(invoke: Invoke) = answer(invoke) {
    val copy = invoke.parseArgs(PickedCopy::class.java)
    val source = activity.contentResolver.openInputStream(Uri.parse(copy.address))
      ?: throw IOException("The file cannot be opened.")
    source.use { from -> File(copy.path).outputStream().use { to -> from.copyTo(to) } }
    null
  }

  /** Works beside the thread that draws the app, because the file can come from a slow network. */
  private fun answer(invoke: Invoke, work: () -> JSObject?) {
    thread {
      try {
        val result = work()
        if (result == null) invoke.resolve() else invoke.resolve(result)
      } catch (error: Exception) {
        invoke.reject(error.message ?: error.toString())
      }
    }
  }
}
