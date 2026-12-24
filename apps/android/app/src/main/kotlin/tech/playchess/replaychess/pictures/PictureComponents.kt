package tech.playchess.replaychess.pictures

import coil3.ComponentRegistry

/** Adds to the picture loader of the app. Only the debug build has one: it reads the pictures of the fixture scenarios. */
fun interface PictureComponents {
    fun addTo(registry: ComponentRegistry.Builder)
}
