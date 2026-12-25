package tech.playchess.replaychess.feature.profile.edit

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Rect
import android.net.Uri
import android.os.Bundle
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import coil3.SingletonImageLoader
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.toBitmap
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ProfileApi
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.AvatarChoice
import tech.playchess.replaychess.core.data.model.MyProfile
import tech.playchess.replaychess.core.data.model.ProfileChange
import tech.playchess.replaychess.core.data.model.ProfileVisibility
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.feature.profile.lasting
import javax.inject.Inject

/** The picture that becomes the avatar with the next save. */
internal sealed interface Picture {
    data object Keep : Picture

    data object Initials : Picture

    /** Sent to the storage under [key]. */
    data class Uploaded(val key: String, val bitmap: Bitmap) : Picture
}

/** What the person typed and chose. */
internal data class ProfileDraft(
    val name: String,
    val bio: String,
    val country: String?,
    val visibility: ProfileVisibility,
    val picture: Picture = Picture.Keep,
) {
    /** Only the changed values. Null when nothing changed. */
    fun change(saved: MyProfile): ProfileChange? {
        val name = ProfileRules.name(name).takeIf { it != saved.displayName }
        val bio = ProfileRules.bio(bio).takeIf { it != saved.bio.orEmpty() }
        val change = ProfileChange(
            displayName = name,
            bio = bio,
            countryCode = country.orEmpty().takeIf { it != saved.countryCode.orEmpty() },
            visibility = visibility.takeIf { it != saved.visibility },
            avatar = when (picture) {
                Picture.Keep -> null
                Picture.Initials -> AvatarChoice.Initials.takeIf { saved.avatarUrl != null }
                is Picture.Uploaded -> AvatarChoice.Upload(picture.key)
            },
        )
        return change.takeIf { it != ProfileChange() }
    }
}

internal data class EditState(
    val saved: MyProfile? = null,
    val failure: LoadFailure? = null,
    val country: String? = null,
    val visibility: ProfileVisibility = ProfileVisibility.Private,
    val picture: Picture = Picture.Keep,
    /** To be cropped. */
    val photo: Bitmap? = null,
    val uploading: Boolean = false,
    val uploadProblem: String? = null,
    val saving: Boolean = false,
    /** This draft could not be saved. */
    val unsaved: ProfileDraft? = null,
    val savedOnce: Boolean = false,
    /** What the server said about a value, a blocked word for example: the value and the sentence. */
    val refusedName: Pair<String, String>? = null,
    val refusedBio: Pair<String, String>? = null,
) {
    fun draft(name: CharSequence, bio: CharSequence) = ProfileDraft(name.toString(), bio.toString(), country, visibility, picture)

    /** A value is checked only after it changed: an old name that breaks a rule must not stop the rest. */
    fun nameProblem(draft: ProfileDraft): String? = when {
        saved == null || ProfileRules.name(draft.name) == saved.displayName -> null
        else -> ProfileRules.nameProblem(draft.name) ?: refusedName?.takeIf { it.first == draft.name }?.second
    }

    fun bioProblem(draft: ProfileDraft): String? = when {
        saved == null || ProfileRules.bio(draft.bio) == saved.bio.orEmpty() -> null
        else -> ProfileRules.bioProblem(draft.bio) ?: refusedBio?.takeIf { it.first == draft.bio }?.second
    }

    fun isValid(draft: ProfileDraft): Boolean = nameProblem(draft) == null && bioProblem(draft) == null

    fun isDirty(draft: ProfileDraft): Boolean = saved != null && draft.change(saved) != null

    fun canSave(draft: ProfileDraft): Boolean = isDirty(draft) && isValid(draft) && !uploading && !saving

    fun status(draft: ProfileDraft): String = when {
        saving -> "Saving…"
        uploading -> "Uploading your photo."
        !isValid(draft) -> "Fix the highlighted fields to save."
        unsaved == draft -> "Couldn’t save your changes. Nothing was lost."
        isDirty(draft) -> "You have unsaved changes."
        savedOnce -> "All changes saved."
        else -> "No changes yet."
    }

    fun hasPicture(): Boolean = when (picture) {
        Picture.Keep -> saved?.avatarUrl != null
        Picture.Initials -> false
        is Picture.Uploaded -> true
    }
}

/** Reads a chosen picture upright and not larger than needed. Null: it is not a picture. */
internal fun interface PhotoReader {
    suspend fun read(uri: Uri): Bitmap?
}

@Module
@InstallIn(SingletonComponent::class)
internal object PhotoModule {
    private const val PHOTO_SIDE = 1_600

    @Provides
    fun reader(@ApplicationContext context: Context): PhotoReader = PhotoReader { uri ->
        val request = ImageRequest.Builder(context)
            .data(uri)
            .size(PHOTO_SIDE)
            .allowHardware(false)
            .memoryCachePolicy(CachePolicy.DISABLED)
            .diskCachePolicy(CachePolicy.DISABLED)
            .build()
        (SingletonImageLoader.get(context).execute(request) as? SuccessResult)?.image?.toBitmap()
    }
}

@HiltViewModel
internal class EditProfileViewModel @Inject constructor(
    private val api: ApiClient,
    private val session: SessionStore,
    private val photos: PhotoReader,
    private val handle: SavedStateHandle,
    @AppScope private val app: CoroutineScope,
) : ViewModel() {
    private val mutable = MutableStateFlow(EditState())
    val state: StateFlow<EditState> = mutable.asStateFlow()
    val name = TextFieldState()
    val bio = TextFieldState()
    private var failures = 0

    /** What was typed before the system stopped the app, for example while the person was choosing a photo. */
    private var typed: Bundle? = handle[DRAFT]

    init {
        handle.setSavedStateProvider(DRAFT) { typed ?: draft() }
        load()
    }

    private fun draft() = Bundle().apply {
        val now = mutable.value
        if (now.saved == null) return@apply
        putString(NAME, name.text.toString())
        putString(BIO, bio.text.toString())
        putString(COUNTRY, now.country)
        putString(VISIBILITY, now.visibility.name)
    }

    private fun putBack(draft: Bundle) {
        name.setTextAndPlaceCursorAtEnd(draft.getString(NAME) ?: return)
        bio.setTextAndPlaceCursorAtEnd(draft.getString(BIO).orEmpty())
        val visibility = ProfileVisibility.entries.firstOrNull { it.name == draft.getString(VISIBILITY) }
        mutable.update { it.copy(country = draft.getString(COUNTRY), visibility = visibility ?: it.visibility) }
    }

    fun load() {
        mutable.update { it.copy(failure = null) }
        viewModelScope.launch {
            try {
                show(api.send(ProfileApi.profile()).data)
                typed?.let(::putBack)
                typed = null
            } catch (e: ApiException) {
                failures++
                mutable.update { it.copy(failure = LoadFailure.of(e.error, "your profile", failures)) }
            }
        }
    }

    private fun show(profile: MyProfile) {
        name.setTextAndPlaceCursorAtEnd(profile.displayName)
        bio.setTextAndPlaceCursorAtEnd(profile.bio.orEmpty())
        mutable.update {
            it.copy(saved = profile, country = profile.countryCode, visibility = profile.visibility, picture = Picture.Keep)
        }
    }

    /** The screen came back: the username may have been chosen in the settings meanwhile. */
    fun onShown() {
        if (mutable.value.saved?.username != null || mutable.value.saved == null) return
        viewModelScope.launch {
            val username = try {
                api.send(ProfileApi.profile()).data.username
            } catch (_: ApiException) {
                return@launch
            }
            mutable.update { it.copy(saved = it.saved?.copy(username = username)) }
        }
    }

    fun choose(country: String?) = mutable.update { it.copy(country = country) }

    fun choose(visibility: ProfileVisibility) = mutable.update { it.copy(visibility = visibility) }

    fun useInitials() = mutable.update { it.copy(picture = Picture.Initials, uploadProblem = null) }

    fun pick(uri: Uri) {
        viewModelScope.launch {
            val photo = photos.read(uri)
            mutable.update {
                it.copy(photo = photo, uploadProblem = if (photo == null) "This picture can’t be read. Choose another one." else null)
            }
        }
    }

    fun dropPhoto() = mutable.update { it.copy(photo = null) }

    /** Cuts [square] out of the photo and sends it. */
    fun usePhoto(square: Rect) {
        val photo = mutable.value.photo ?: return
        if (mutable.value.uploading) return
        mutable.update { it.copy(photo = null, uploading = true, uploadProblem = null) }
        viewModelScope.launch {
            val problem = try {
                val avatar = withContext(Dispatchers.Default) { photo.avatar(square) }
                val bytes = withContext(Dispatchers.Default) { avatar.jpeg() }
                val place = api.send(ProfileApi.avatarUpload("image/jpeg", bytes.size)).data
                api.upload(place.uploadUrl, place.headers, bytes)
                mutable.update { it.copy(picture = Picture.Uploaded(place.key, avatar)) }
                null
            } catch (e: ApiException) {
                if (e.error.code == ApiErrorCode.RATE_LIMITED) {
                    "You changed your photo many times. Try again in an hour."
                } else {
                    "Upload failed. Try again."
                }
            }
            mutable.update { it.copy(uploading = false, uploadProblem = problem) }
        }
    }

    fun save(then: () -> Unit) {
        val now = mutable.value
        val draft = now.draft(name.text, bio.text)
        val change = now.saved?.let(draft::change) ?: return
        if (!now.canSave(draft)) return
        mutable.update { it.copy(saving = true, unsaved = null) }
        viewModelScope.launch {
            try {
                show(api.send(ProfileApi.saveProfile(change)).data)
                mutable.update { it.copy(saving = false, savedOnce = true) }
                then()
                // The name and the picture of the top bar, also when the page is left at once.
                app.lasting().launch { session.refresh() }
            } catch (e: ApiException) {
                val name = e.error.fields["displayName"]?.let { draft.name to it }
                val bio = e.error.fields["bio"]?.let { draft.bio to it }
                mutable.update { it.copy(saving = false, unsaved = draft, refusedName = name, refusedBio = bio) }
            }
        }
    }

    private companion object {
        const val DRAFT = "draft"
        const val NAME = "name"
        const val BIO = "bio"
        const val COUNTRY = "country"
        const val VISIBILITY = "visibility"
    }
}
