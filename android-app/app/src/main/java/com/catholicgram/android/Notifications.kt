package com.catholicgram.android

import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray

/**
 * 휴대폰 알림: 채널 하나('가톨릭그램 알림', 소리 = 찬미예수님 — Play 앱 1.0.2 와 같은 채널 id 라 교우가 바꿔 둔 소리·끔은 그대로),
 * 같은 tag 의 알림은 하나로 합침(웹 sw.js combined() 와 같은 방식: 제목에 개수, 최근 다섯 줄).
 */
object Notifications {
    const val CHANNEL_ID = "catholicgram_praise_v1"
    const val EXTRA_URL = "cg_url"
    private const val PREFS = "cg_notify"

    // 소리 고르기 (2026-11-29): 웹 설정의 알림 소리(lib/alert-sound ALERT_SOUNDS 의 key)마다 알림 채널 하나 — 안드로이드는 채널마다 소리가 정해져 있음.
    // 찬미예수님은 예전부터 쓰던 채널(catholicgram_praise_v1) 그대로라 교우가 휴대폰 설정에서 바꿔 둔 것이 유지됨. 'off' = 소리 없이 진동만
    private val SOUNDS = mapOf(
        "praise" to R.raw.catholicgram_praise, "voice-amen" to R.raw.sound_voice_amen, "voice-chanmi" to R.raw.sound_voice_chanmi,
        "voice-peace" to R.raw.sound_voice_peace, "dingdong" to R.raw.sound_dingdong, "bell" to R.raw.sound_bell, "amen" to R.raw.sound_amen,
        "harp" to R.raw.sound_harp, "chime" to R.raw.sound_chime, "bird" to R.raw.sound_bird, "drop" to R.raw.sound_drop,
    )
    private val NAMES = mapOf(
        "praise" to "찬미예수님", "voice-amen" to "아멘!", "voice-chanmi" to "찬미!", "voice-peace" to "평화!", "dingdong" to "띵동",
        "bell" to "성당 종소리", "amen" to "아멘 오르간", "harp" to "하프", "chime" to "방울", "bird" to "새소리", "drop" to "물방울", "off" to "소리 없음",
    )
    private const val SOUND_PREFS = "cg_sound"

    private fun channelIdFor(key: String) = if (key == "praise") CHANNEL_ID else "catholicgram_${key.replace('-', '_')}_v1"

    /** 지금 고른 소리 (웹이 sound 명령으로 알려 줌, 처음엔 찬미예수님) */
    fun soundKey(context: Context): String =
        context.getSharedPreferences(SOUND_PREFS, Context.MODE_PRIVATE).getString("key", "praise")?.takeIf { it == "off" || SOUNDS.containsKey(it) } ?: "praise"

    /** 웹 설정에서 소리를 바꾸면: 기억하고, 그 채널을 만들고, 쓰지 않는 다른 소리 채널은 지워 휴대폰 설정 화면을 깔끔하게 */
    fun setSound(context: Context, key: String) {
        val k = if (key == "off" || SOUNDS.containsKey(key)) key else "praise"
        context.getSharedPreferences(SOUND_PREFS, Context.MODE_PRIVATE).edit().putString("key", k).apply()
        ensureChannel(context)
        if (Build.VERSION.SDK_INT < 26) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val keep = setOf(CHANNEL_ID, channelIdFor(k))
        manager.notificationChannels.filter { it.id.startsWith("catholicgram_") && it.id !in keep }.forEach { manager.deleteNotificationChannel(it.id) }
    }

    fun ensureChannel(context: Context): String {
        val key = soundKey(context)
        val id = channelIdFor(key)
        if (Build.VERSION.SDK_INT < 26) return id
        val manager = context.getSystemService(NotificationManager::class.java) ?: return id
        if (manager.getNotificationChannel(id) != null) return id
        val name = if (key == "praise") context.getString(R.string.channel_name) else "${context.getString(R.string.channel_name)} · ${NAMES[key] ?: key}"
        val channel = NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH).apply {
            description = context.getString(R.string.channel_desc)
            val raw = SOUNDS[key]
            if (raw == null) setSound(null, null)
            else setSound(Uri.parse("${ContentResolver.SCHEME_ANDROID_RESOURCE}://${context.packageName}/$raw"), AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build())
            enableVibration(true)
            lightColor = Color.parseColor("#D9AA4B")
        }
        manager.createNotificationChannel(channel)
        return id
    }

    /** 알림 띄우기 (같은 tag 면 합침) */
    @SuppressLint("MissingPermission")
    fun show(context: Context, title: String, body: String, url: String, tag: String?, groupTitle: String?, groupUrl: String?) {
        val channelId = ensureChannel(context)
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) return
        val key = tag?.takeIf { it.isNotBlank() } ?: "cg-${System.currentTimeMillis()}"
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val lines = try { JSONArray(prefs.getString("lines:$key", "[]")) } catch (e: Exception) { JSONArray() }
        val urls = try { JSONArray(prefs.getString("urls:$key", "[]")) } catch (e: Exception) { JSONArray() }
        val active = manager.activeNotifications.any { it.tag == key }
        if (!active) { while (lines.length() > 0) lines.remove(0); while (urls.length() > 0) urls.remove(0) }
        lines.put(if (groupTitle != null) "$title · $body" else body)
        urls.put(url)
        prefs.edit().putString("lines:$key", lines.toString()).putString("urls:$key", urls.toString()).apply()
        val count = lines.length()
        val distinctUrls = (0 until urls.length()).map { urls.getString(it) }.distinct()
        val shownTitle = when {
            count <= 1 -> title
            groupTitle != null -> "$groupTitle ${count}개"
            else -> "$title ($count)"
        }
        val openUrl = if (count > 1 && distinctUrls.size > 1 && groupUrl != null) groupUrl else url
        val intent = Intent(context, MainActivity::class.java)
            .putExtra(EXTRA_URL, openUrl)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val pending = PendingIntent.getActivity(context, key.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_stat_cg)
            .setColor(Color.parseColor("#101A3F"))
            .setContentTitle(shownTitle)
            .setContentText(if (count <= 1) body else lines.getString(count - 1))
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(pending)
            .setOnlyAlertOnce(false)
        if (count > 1) {
            val style = NotificationCompat.InboxStyle()
            for (i in count - 1 downTo maxOf(0, count - 5)) style.addLine(lines.getString(i))
            builder.setStyle(style).setNumber(count)
        } else {
            builder.setStyle(NotificationCompat.BigTextStyle().bigText(body))
        }
        manager.notify(key, 1, builder.build())
    }

    /** 이미 확인한 알림 지우기 (tag 없으면 모두) */
    fun clear(context: Context, tag: String?) {
        val manager = NotificationManagerCompat.from(context)
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (tag == null) {
            manager.cancelAll()
            prefs.clear()
        } else {
            manager.cancel(tag, 1)
            prefs.remove("lines:$tag").remove("urls:$tag")
        }
        prefs.apply()
    }
}
