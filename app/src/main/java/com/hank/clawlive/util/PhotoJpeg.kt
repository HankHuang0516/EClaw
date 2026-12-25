package com.hank.clawlive.util

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import timber.log.Timber
import java.io.ByteArrayOutputStream

/** A chosen photo as a JPEG the server accepts, whatever its format (HEIC too) and size. */
object PhotoJpeg {
    private const val MAX_SIDE = 2048
    private const val QUALITY = 85

    /** Null when this phone cannot read the picture. */
    fun read(resolver: ContentResolver, uri: Uri): ByteArray? = try {
        val picture = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) decode(resolver, uri) else decodeOld(resolver, uri)
        picture?.let {
            // JPEG has no transparency; without this it turns black.
            val flat = Bitmap.createBitmap(it.width, it.height, Bitmap.Config.ARGB_8888)
            Canvas(flat).apply {
                drawColor(Color.WHITE)
                drawBitmap(it, 0f, 0f, null)
            }
            ByteArrayOutputStream().also { out -> flat.compress(Bitmap.CompressFormat.JPEG, QUALITY, out) }.toByteArray()
        }
    } catch (e: Exception) {
        Timber.w(e, "Photo cannot be read")
        null
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.P)
    private fun decode(resolver: ContentResolver, uri: Uri): Bitmap =
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(resolver, uri)) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            val longest = maxOf(info.size.width, info.size.height)
            if (longest > MAX_SIDE) {
                decoder.setTargetSize(
                    maxOf(1, info.size.width * MAX_SIDE / longest),
                    maxOf(1, info.size.height * MAX_SIDE / longest)
                )
            }
        }

    private fun decodeOld(resolver: ContentResolver, uri: Uri): Bitmap? {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
        options.inSampleSize = 1
        while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > MAX_SIDE) options.inSampleSize *= 2
        options.inJustDecodeBounds = false
        val picture = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) } ?: return null
        val degrees = resolver.openInputStream(uri)?.use {
            when (ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                else -> 0f
            }
        } ?: 0f
        if (degrees == 0f) return picture
        return Bitmap.createBitmap(picture, 0, 0, picture.width, picture.height, Matrix().apply { postRotate(degrees) }, true)
    }
}
