package tech.playchess.replaychess.core.data.service

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.Looper
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import tech.playchess.replaychess.core.data.http.NetworkState
import javax.inject.Inject
import javax.inject.Singleton

internal interface PhoneState : NetworkState {
    /** True while the phone has a network, whether or not it leads anywhere. */
    val online: StateFlow<Boolean>

    /** True while a screen of the app is visible. */
    val foreground: StateFlow<Boolean>

    override fun isOnline(): Boolean = online.value
}

/** Listens for as long as the process lives. */
@Singleton
internal class AndroidPhoneState @Inject constructor(@ApplicationContext context: Context) : PhoneState {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val networks = MutableStateFlow(connectivity.activeNetwork != null)
    private val visible = MutableStateFlow(false)

    override val online: StateFlow<Boolean> = networks.asStateFlow()
    override val foreground: StateFlow<Boolean> = visible.asStateFlow()

    init {
        connectivity.registerDefaultNetworkCallback(
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    networks.value = true
                }

                // The last one is gone: a network that takes over comes with `onAvailable`, and never with this. `activeNetwork`
                // may not be asked in here, it can still name the one that was lost.
                override fun onLost(network: Network) {
                    networks.value = false
                }
            },
        )
        // A lifecycle can only be observed from the main thread. A new observer hears the current state at once.
        Handler(Looper.getMainLooper()).post {
            ProcessLifecycleOwner.get().lifecycle.addObserver(
                object : DefaultLifecycleObserver {
                    override fun onStart(owner: LifecycleOwner) {
                        visible.value = true
                    }

                    override fun onStop(owner: LifecycleOwner) {
                        visible.value = false
                    }
                },
            )
        }
    }
}
