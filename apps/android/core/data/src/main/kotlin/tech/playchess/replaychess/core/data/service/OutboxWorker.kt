package tech.playchess.replaychess.core.data.service

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import java.util.concurrent.TimeUnit
import javax.inject.Inject

/** Sends the outbox after the app was closed, as soon as there is a network. */
internal class OutboxWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    @EntryPoint
    @InstallIn(SingletonComponent::class)
    interface Services {
        fun outbox(): AccountOutbox
    }

    override suspend fun doWork(): Result {
        val outbox = EntryPointAccessors.fromApplication(applicationContext, Services::class.java).outbox()
        return when {
            outbox.flush(TIMEOUT_MILLIS) || outbox.needsMembership -> Result.success()
            runAttemptCount < MOST_TRIES -> Result.retry()
            // The next start of the app sends it.
            else -> Result.failure()
        }
    }

    /** One job, so a second one changes nothing. It sends for whoever is signed in then, and its name says nothing about them. */
    class Schedule @Inject constructor(@ApplicationContext private val context: Context) : OutboxSchedule {
        override fun runLater() {
            val work = OneTimeWorkRequestBuilder<OutboxWorker>()
                .setConstraints(Constraints(requiredNetworkType = NetworkType.CONNECTED))
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, FIRST_PAUSE_SECONDS, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork("outbox", ExistingWorkPolicy.KEEP, work)
        }
    }

    private companion object {
        const val TIMEOUT_MILLIS = 60_000L
        const val FIRST_PAUSE_SECONDS = 30L
        const val MOST_TRIES = 8
    }
}
