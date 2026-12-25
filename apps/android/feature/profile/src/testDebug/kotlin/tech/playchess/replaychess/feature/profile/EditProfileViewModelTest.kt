package tech.playchess.replaychess.feature.profile

import android.graphics.Bitmap
import android.graphics.Rect
import android.net.Uri
import android.os.Bundle
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.lifecycle.SavedStateHandle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonObject
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ProfileApi
import tech.playchess.replaychess.core.data.fixture.FixtureApi
import tech.playchess.replaychess.core.data.model.ProfileVisibility
import tech.playchess.replaychess.feature.profile.edit.Countries
import tech.playchess.replaychess.feature.profile.edit.EditProfileViewModel
import tech.playchess.replaychess.feature.profile.edit.Picture
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class EditProfileViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val api = FixtureApi()
    private val session = FakeSession.of(api)
    private val path = ProfileApi.profile().path

    @BeforeTest fun start() = Dispatchers.setMain(dispatcher)

    @AfterTest fun stop() = Dispatchers.resetMain()

    private fun TestScope.model(
        handle: SavedStateHandle = SavedStateHandle(),
        photo: Bitmap? = Bitmap.createBitmap(900, 600, Bitmap.Config.ARGB_8888),
    ): EditProfileViewModel = EditProfileViewModel(api, session, { photo }, handle, this).also { advanceUntilIdle() }

    private fun EditProfileViewModel.draft() = state.value.draft(name.text, bio.text)

    private fun sent(): JsonObject = api.sentTo(path).last { it.method.name == "PATCH" }.body as JsonObject

    @Test
    fun `only what changed is sent, and the top bar hears of it`() = runTest(dispatcher) {
        val model = model()
        assertFalse(model.state.value.canSave(model.draft()))
        assertEquals("No changes yet.", model.state.value.status(model.draft()))
        model.bio.setTextAndPlaceCursorAtEnd("Quiet positions.")
        model.choose(ProfileVisibility.Private)
        assertTrue(model.state.value.canSave(model.draft()))
        var saved = false
        model.save { saved = true }
        assertTrue(model.state.value.saving)
        advanceUntilIdle()
        assertTrue(saved)
        assertEquals(setOf("bio", "visibility"), sent().keys)
        assertEquals(1, session.refreshes)
        assertEquals("All changes saved.", model.state.value.status(model.draft()))
    }

    @Test
    fun `a failure loses nothing, and a refused name is told at its field`() = runTest(dispatcher) {
        val model = model()
        model.name.setTextAndPlaceCursorAtEnd("Rude Word")
        api.on(path) { throw ApiException(ApiError(ApiErrorCode.NETWORK)) }
        model.save { error("not saved") }
        advanceUntilIdle()
        assertEquals("Couldn’t save your changes. Nothing was lost.", model.state.value.status(model.draft()))
        assertEquals("Rude Word", model.name.text.toString())
        val fields = mapOf("displayName" to "Choose another name.")
        api.on(path) { throw ApiException(ApiError(ApiErrorCode.VALIDATION_FAILED, status = 422, fields = fields)) }
        model.save { error("not saved") }
        advanceUntilIdle()
        assertEquals("Choose another name.", model.state.value.nameProblem(model.draft()))
        model.name.setTextAndPlaceCursorAtEnd("Kind Word")
        assertNull(model.state.value.nameProblem(model.draft()))
    }

    @Test
    fun `a photo is cut, sent, and becomes the picture with the next save`() = runTest(dispatcher) {
        val model = model()
        model.pick(Uri.parse("content://photo/1"))
        advanceUntilIdle()
        assertNotNull(model.state.value.photo)
        model.usePhoto(Rect(150, 0, 750, 600))
        awaitUpload(model)
        assertIs<Picture.Uploaded>(model.state.value.picture)
        assertEquals(1, api.uploads.size)
        model.save {}
        advanceUntilIdle()
        assertEquals(setOf("avatar"), sent().keys)
    }

    @Test
    fun `a file that is no picture, and an upload that fails`() = runTest(dispatcher) {
        val none = model(photo = null)
        none.pick(Uri.parse("content://photo/1"))
        advanceUntilIdle()
        assertEquals("This picture can’t be read. Choose another one.", none.state.value.uploadProblem)

        val model = model()
        api.on(ProfileApi.avatarUpload("image/jpeg", 1).path) { throw ApiException(ApiError(ApiErrorCode.NETWORK)) }
        model.pick(Uri.parse("content://photo/1"))
        advanceUntilIdle()
        model.usePhoto(Rect(0, 0, 600, 600))
        awaitUpload(model)
        assertEquals("Upload failed. Try again.", model.state.value.uploadProblem)
        assertEquals(Picture.Keep, model.state.value.picture)
    }

    /** The picture is cut on a real thread. */
    private fun TestScope.awaitUpload(model: EditProfileViewModel) {
        repeat(200) {
            advanceUntilIdle()
            if (!model.state.value.uploading) return
            Thread.sleep(10)
        }
        error("Still uploading")
    }

    @Test
    fun `what was typed comes back after the system stopped the app`() = runTest(dispatcher) {
        val handle = SavedStateHandle()
        val before = model(handle)
        before.name.setTextAndPlaceCursorAtEnd("New Name")
        before.bio.setTextAndPlaceCursorAtEnd("New bio")
        before.choose("NO")
        before.choose(ProfileVisibility.Private)
        val kept: Bundle = handle.savedStateProvider().saveState()

        val after = model(SavedStateHandle.createHandle(kept, null))
        assertEquals("New Name", after.name.text.toString())
        assertEquals("New bio", after.bio.text.toString())
        assertEquals("NO", after.state.value.country)
        assertEquals(ProfileVisibility.Private, after.state.value.visibility)
        assertTrue(after.state.value.isDirty(after.draft()))
    }

    @Test
    fun `a country that nobody knows does not stop the page`() {
        assertEquals("Norway", Countries.name("NO"))
        assertEquals("", Countries.name(""))
        assertEquals("England", Countries.name("England"))
        assertEquals("GB-ENG", Countries.name("GB-ENG"))
    }
}
