package dev.agentx.phone

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdateLogicTest {
    private fun release(tag: String, apk: String? = "AgentX-$tag.apk", draft: Boolean = false, pre: Boolean = false) =
        """{"tag_name":"$tag","draft":$draft,"prerelease":$pre,"assets":[
            {"name":"notes.txt","browser_download_url":"https://github.com/o/r/releases/download/$tag/notes.txt"}
            ${if (apk != null) """,{"name":"$apk","size":2935642,"browser_download_url":"https://github.com/o/r/releases/download/$tag/$apk"}""" else ""}
        ]}"""

    @Test fun versionCodeMatchesTheHandBuiltApk() {
        // AgentX-0.364.1-2d5a019a.apk was built with versionCode 36401.
        assertEquals(36401L, UpdateLogic.versionCode("0.364.1"))
        assertEquals(36401L, UpdateLogic.versionCode("v0.364.1"))
        assertEquals(10_000_000L, UpdateLogic.versionCode("1.0.0"))
        assertNull(UpdateLogic.versionCode("0.364.100"))
        assertNull(UpdateLogic.versionCode("0.364"))
        assertNull(UpdateLogic.versionCode("0.364.1-beta"))
    }

    @Test fun newestSkipsReleasesWithoutAnApk() {
        val list = JSONArray("[${release("v0.366.2", apk = null)},${release("v0.365.0")},${release("v0.364.1")}]")
        val r = UpdateLogic.newest(list)!!
        assertEquals("0.365.0", r.version)
        assertEquals(36500L, r.code)
        assertEquals("https://github.com/o/r/releases/download/v0.365.0/AgentX-v0.365.0.apk", r.apkUrl)
        assertEquals(2935642L, r.size)
    }

    @Test fun newestSkipsDraftsAndPrereleases() {
        val list = JSONArray("[${release("v0.367.0", draft = true)},${release("v0.366.0", pre = true)},${release("v0.364.1")}]")
        assertEquals("0.364.1", UpdateLogic.newest(list)!!.version)
    }

    @Test fun newestIgnoresDownloadsOutsideGitHub() {
        val bad = """{"tag_name":"v0.400.0","assets":[{"name":"x.apk","browser_download_url":"https://evil.example/x.apk"}]}"""
        assertEquals("0.364.1", UpdateLogic.newest(JSONArray("[$bad,${release("v0.364.1")}]"))!!.version)
        assertNull(UpdateLogic.newest(JSONArray("[$bad]")))
    }

    @Test fun onlyAHigherCodeIsAnUpdate() {
        val r = AppRelease("0.365.0", 36500, "https://github.com/x.apk", 1)
        assertTrue(UpdateLogic.isNewer(r, 36401))
        assertFalse(UpdateLogic.isNewer(r, 36500))
        assertFalse(UpdateLogic.isNewer(null, 1))
    }

    @Test fun releaseSurvivesPrefs() {
        val r = AppRelease("0.365.0", 36500, "https://github.com/x.apk", 7)
        assertEquals(r, AppRelease.fromJson(r.toJson()))
        assertNull(AppRelease.fromJson("not json"))
        assertNull(AppRelease.fromJson(null))
    }

    @Test fun openChecksAtMostEveryHalfHour() {
        val t = 1_000_000_000L
        assertTrue(UpdateLogic.dueOnOpen(0, t))
        assertFalse(UpdateLogic.dueOnOpen(t, t + 29 * 60_000))
        assertTrue(UpdateLogic.dueOnOpen(t, t + 30 * 60_000))
        // Clock moved back: check rather than wait.
        assertTrue(UpdateLogic.dueOnOpen(t, t - 1))
    }
}
