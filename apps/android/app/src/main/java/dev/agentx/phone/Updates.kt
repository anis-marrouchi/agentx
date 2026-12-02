package dev.agentx.phone

import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Log
import android.widget.TextView
import android.widget.Toast
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONArray
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * The app keeps itself on the latest release (#2906). The release workflow
 * attaches a signed APK to each release that changes the app; this checks
 * GitHub's release list when the app opens and once a day, and offers the
 * newer one with a notification. One tap downloads it and starts Android's
 * install. Android only installs it over this app when it is signed with the
 * same key, so a file from anywhere else is refused by the phone itself.
 *
 * Builds without `agentxUpdateRepo` (built by hand) never check.
 */
object Updates {
    private const val TAG = "AgentXUpdate"
    private const val CHANNEL = "updates"
    private const val NOTIFY_ID = 2906
    private const val DAILY = "update-check"
    private const val NOW = "update-check-now"
    private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

    val enabled: Boolean get() = BuildConfig.UPDATE_REPO.isNotEmpty()

    fun installedName(): String = BuildConfig.VERSION_NAME

    fun installedCode(ctx: Context): Long {
        val info = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
        @Suppress("DEPRECATION")
        return if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
    }

    /** The daily check, and a check now when the app opens (at most every
     *  30 minutes) or was just updated ([force]). */
    fun schedule(ctx: Context, force: Boolean = false) {
        if (!enabled) return
        val wm = WorkManager.getInstance(ctx)
        val daily = PeriodicWorkRequestBuilder<UpdateWorker>(1, TimeUnit.DAYS).setConstraints(online).build()
        wm.enqueueUniquePeriodicWork(DAILY, ExistingPeriodicWorkPolicy.KEEP, daily)
        if (!force && !UpdateLogic.dueOnOpen(Prefs(ctx).updateCheckedAt, System.currentTimeMillis())) return
        wm.enqueueUniqueWork(NOW, ExistingWorkPolicy.REPLACE, OneTimeWorkRequestBuilder<UpdateWorker>().setConstraints(online).build())
    }

    /** Blocking. Tells the computer which version runs here, asks GitHub for
     *  the newest release with an APK, and offers it when it is newer.
     *  Returns the offer, or null when this is the latest. */
    fun check(ctx: Context): AppRelease? {
        val prefs = Prefs(ctx)
        reportVersion(prefs)
        prefs.updateCheckedAt = System.currentTimeMillis()
        val newest = UpdateLogic.newest(fetchReleases())
        val offer = newest?.takeIf { UpdateLogic.isNewer(it, installedCode(ctx)) }
        prefs.updateOffer = offer
        if (offer != null) notifyOffer(ctx, offer) else ctx.getSystemService(NotificationManager::class.java)?.cancel(NOTIFY_ID)
        Log.i(TAG, "checked: installed ${installedName()}, newest ${newest?.version ?: "none"}, offer ${offer?.version ?: "none"}")
        return offer
    }

    /** Best effort: the computer shows it in `agentx app devices`. */
    private fun reportVersion(prefs: Prefs) {
        val base = prefs.baseUrl ?: return
        val token = prefs.token ?: return
        try { Api.postDevice(base, token, installedName()) } catch (e: IOException) { Log.w(TAG, "version not reported: ${e.message}") }
    }

    private fun fetchReleases(): JSONArray {
        val conn = URL("https://api.github.com/repos/${BuildConfig.UPDATE_REPO}/releases?per_page=30").openConnection() as HttpURLConnection
        conn.connectTimeout = 15_000
        conn.readTimeout = 20_000
        conn.setRequestProperty("Accept", "application/vnd.github+json")
        try {
            if (conn.responseCode != 200) throw IOException("GitHub answered HTTP ${conn.responseCode}.")
            return JSONArray(conn.inputStream.bufferedReader().use { it.readText() })
        } finally {
            conn.disconnect()
        }
    }

    private fun notifyOffer(ctx: Context, offer: AppRelease) {
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        if (nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, ctx.getString(R.string.update_channel), NotificationManager.IMPORTANCE_DEFAULT))
        }
        val tap = PendingIntent.getActivity(
            ctx, NOTIFY_ID, Intent(ctx, UpdateActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = android.app.Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_talk)
            .setContentTitle(ctx.getString(R.string.update_ready, offer.version))
            .setContentText(ctx.getString(R.string.update_tap, installedName(), offer.version))
            .setContentIntent(tap)
            .setAutoCancel(true)
            .build()
        try { nm.notify(NOTIFY_ID, n) } catch (e: SecurityException) { Log.w(TAG, "no notification permission") }
    }

    /** Blocking. Downloads the APK into the app's cache. */
    fun download(ctx: Context, offer: AppRelease): File {
        val file = File(ctx.cacheDir, "update.apk")
        val conn = URL(offer.apkUrl).openConnection() as HttpURLConnection
        conn.connectTimeout = 15_000
        conn.readTimeout = 60_000
        try {
            if (conn.responseCode != 200) throw IOException("The download answered HTTP ${conn.responseCode}.")
            conn.inputStream.use { input -> file.outputStream().use { input.copyTo(it) } }
        } finally {
            conn.disconnect()
        }
        if (offer.size > 0 && file.length() != offer.size) throw IOException("The download stopped before the end.")
        return file
    }

    /** Hands the APK to Android's installer. Android asks the owner to
     *  confirm (InstallReceiver opens that screen) and refuses a file not
     *  signed with this app's key. */
    fun install(ctx: Context, apk: File) {
        val installer = ctx.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(ctx.packageName)
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            apk.inputStream().use { input ->
                session.openWrite("agentx.apk", 0, apk.length()).use { out ->
                    input.copyTo(out)
                    session.fsync(out)
                }
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val done = PendingIntent.getBroadcast(ctx, id, Intent(ctx, InstallReceiver::class.java), flags)
            session.commit(done.intentSender)
        }
    }
}

class UpdateWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result = try {
        Updates.check(applicationContext)
        Result.success()
    } catch (e: Exception) {
        Log.w("AgentXUpdate", "check failed: ${e.message}")
        if (runAttemptCount >= 3) Result.success() else Result.retry()
    }
}

/** Android's answer to the install: the confirm screen, or why it failed. */
class InstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PackageInstaller.STATUS_SUCCESS -> Unit // The app is replaced; BootReceiver reports the new version.
            else -> {
                val why = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "status $status"
                Log.w("AgentXUpdate", "install failed: $why")
                Toast.makeText(context, context.getString(R.string.update_failed, why), Toast.LENGTH_LONG).show()
            }
        }
    }
}

/**
 * One tap from the notification or the settings screen: shows the version
 * it moves to, asks once for "Install unknown apps" if Android needs it,
 * then downloads and starts the install.
 */
class UpdateActivity : Activity() {
    private lateinit var text: TextView
    private var started = false
    private var askedAllow = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        text = TextView(this).apply {
            setPadding(64, 96, 64, 64)
            textSize = 18f
            accessibilityLiveRegion = TextView.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        setContentView(text)
    }

    override fun onResume() {
        super.onResume()
        if (started) return
        val offer = Prefs(this).updateOffer
        if (offer == null || !UpdateLogic.isNewer(offer, Updates.installedCode(this))) {
            text.text = getString(R.string.update_latest, Updates.installedName())
            return
        }
        if (Build.VERSION.SDK_INT >= 26 && !packageManager.canRequestPackageInstalls()) {
            text.text = getString(R.string.update_allow)
            // Open Android's switch once; back here without it, just say so.
            if (!askedAllow) startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
            askedAllow = true
            return
        }
        started = true
        text.text = getString(R.string.update_downloading, Updates.installedName(), offer.version)
        thread {
            try {
                val apk = Updates.download(this, offer)
                runOnUiThread { text.text = getString(R.string.update_installing, offer.version) }
                Updates.install(this, apk)
            } catch (e: Exception) {
                Log.w("AgentXUpdate", "update failed: ${e.message}")
                runOnUiThread {
                    started = false
                    text.text = getString(R.string.update_failed, e.message ?: e.javaClass.simpleName)
                }
            }
        }
    }
}
