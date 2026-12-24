package tech.playchess.replaychess.core.realtime.connection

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
import javax.inject.Inject
import javax.inject.Singleton

/** What the phone does that the socket has to follow (`03` section 20). */
internal interface PhoneState {
    /**
     * The network the phone uses now, or null without one. Another value is another network: a connection over the old one is
     * dead even when nobody has noticed yet.
     */
    val network: StateFlow<Long?>

    /** True while a screen of the app is visible. */
    val foreground: StateFlow<Boolean>
}

/** Listens for as long as the process lives. */
@Singleton
internal class AndroidPhoneState @Inject constructor(@ApplicationContext context: Context) : PhoneState {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val networks = MutableStateFlow(connectivity.activeNetwork?.networkHandle)
    private val visible = MutableStateFlow(false)

    override val network: StateFlow<Long?> = networks.asStateFlow()
    override val foreground: StateFlow<Boolean> = visible.asStateFlow()

    init {
        connectivity.registerDefaultNetworkCallback(
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    networks.value = network.networkHandle
                }

                override fun onLost(network: Network) {
                    // When the phone moves to another network, `onAvailable` for the new one comes first.
                    networks.compareAndSet(network.networkHandle, null)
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
