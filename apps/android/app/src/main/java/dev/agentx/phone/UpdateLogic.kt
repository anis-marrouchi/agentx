package dev.agentx.phone

import org.json.JSONArray
import org.json.JSONObject

/** A release that carries the phone app: its version and where its APK is. */
data class AppRelease(val version: String, val code: Long, val apkUrl: String, val size: Long) {
    fun toJson(): String = JSONObject().put("version", version).put("code", code).put("apkUrl", apkUrl).put("size", size).toString()

    companion object {
        fun fromJson(s: String?): AppRelease? = try {
            if (s == null) null else JSONObject(s).let {
                AppRelease(it.getString("version"), it.getLong("code"), it.getString("apkUrl"), it.optLong("size"))
            }
        } catch (_: Exception) { null }
    }
}

/** What the update check decides, apart from Android (#2906). */
object UpdateLogic {
    private val SEMVER = Regex("""^v?(\d{1,3})\.(\d{1,5})\.(\d{1,2})$""")

    /** The version code the release workflow builds with:
     *  major × 10 000 000 + minor × 100 + patch, so 0.364.1 is 36401.
     *  Null for a version this scheme can't hold (patch above 99). */
    fun versionCode(version: String): Long? {
        val (a, b, c) = SEMVER.matchEntire(version.trim())?.destructured ?: return null
        return a.toLong() * 10_000_000 + b.toLong() * 100 + c.toLong()
    }

    /** The newest published release with an APK, from GitHub's
     *  GET /repos/{repo}/releases. Releases with no phone change carry no
     *  APK and are skipped; drafts and pre-releases too. */
    fun newest(releases: JSONArray): AppRelease? {
        var best: AppRelease? = null
        for (i in 0 until releases.length()) {
            val r = releases.optJSONObject(i) ?: continue
            if (r.optBoolean("draft") || r.optBoolean("prerelease")) continue
            val version = r.optString("tag_name").removePrefix("v")
            val code = versionCode(version) ?: continue
            val apk = apkAsset(r.optJSONArray("assets")) ?: continue
            val url = apk.optString("browser_download_url")
            if (!url.startsWith("https://github.com/")) continue
            if (best == null || code > best.code) best = AppRelease(version, code, url, apk.optLong("size"))
        }
        return best
    }

    private fun apkAsset(assets: JSONArray?): JSONObject? {
        if (assets == null) return null
        for (j in 0 until assets.length()) {
            val a = assets.optJSONObject(j) ?: continue
            if (a.optString("name").endsWith(".apk")) return a
        }
        return null
    }

    fun isNewer(release: AppRelease?, installedCode: Long): Boolean = release != null && release.code > installedCode

    /** Opening the app checks at most every 30 minutes; the daily job always does. */
    fun dueOnOpen(lastCheck: Long, now: Long): Boolean = now < lastCheck || now - lastCheck >= 30 * 60_000L
}
