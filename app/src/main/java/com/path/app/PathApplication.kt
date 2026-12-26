package com.path.app

import android.app.Application
import com.path.app.data.android.AndroidScreenTimeGateway
import com.path.app.data.android.NetworkConnectivityMonitor
import com.path.app.data.android.PathLockMonitor
import com.path.app.data.android.PathLockPermissionHelper
import com.path.app.data.android.PathSoundEngine
import com.path.app.data.firebase.FirebaseSessionProvider
import com.path.app.data.firebase.GoogleCredentialHelper
import com.path.app.data.firebase.PathAuthBrokerClient
import com.path.app.data.firebase.PathFirestoreCollabRestorer
import com.path.app.data.firebase.PathFirestoreCollabSync
import com.path.app.data.firebase.PathFirestoreRestorer
import com.path.app.data.firebase.PathFirestoreSync
import com.path.app.data.local.LocalPathStore
import com.path.app.data.local.PathSyncOutbox
import com.path.app.data.local.SecureTokenStore
import com.path.app.data.remote.RenderPathGateway
import com.path.app.data.repository.DefaultPathRepository
import com.path.app.domain.repository.LockScreenTimeGateway
import com.path.app.domain.repository.PathDataRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

class PathApplication : Application() {
    lateinit var repository: PathDataRepository
        private set
    lateinit var screenTimeGateway: LockScreenTimeGateway
        private set
    lateinit var soundEngine: PathSoundEngine
        private set
    lateinit var lockMonitor: PathLockMonitor
        private set
    lateinit var permissionHelper: PathLockPermissionHelper
        private set
    lateinit var tokenStore: SecureTokenStore
        private set
    private lateinit var connectivityMonitor: NetworkConnectivityMonitor
    private val syncScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val syncInFlight = AtomicBoolean(false)

    override fun onCreate() {
        super.onCreate()
        val store = LocalPathStore(this)
        val remote = RenderPathGateway()
        tokenStore = SecureTokenStore(this)
        val firestoreSync = PathFirestoreSync(applicationContext)
        val collabSync = PathFirestoreCollabSync(applicationContext)
        val personalRestorer = PathFirestoreRestorer(applicationContext)
        val collabRestorer = PathFirestoreCollabRestorer(applicationContext)
        val outbox = PathSyncOutbox(applicationContext.filesDir)
        screenTimeGateway = AndroidScreenTimeGateway(this)
        soundEngine = PathSoundEngine(this)
        lockMonitor = PathLockMonitor(this)
        permissionHelper = PathLockPermissionHelper(this, screenTimeGateway)
        val defaultRepo = DefaultPathRepository(
            store = store,
            remote = remote,
            tokenStore = tokenStore,
            brokerClient = PathAuthBrokerClient(),
            firestoreSync = firestoreSync,
            collabSync = collabSync,
            appContext = applicationContext,
            personalRestorer = personalRestorer,
            collabRestorer = collabRestorer,
            outbox = outbox,
            sessionProvider = FirebaseSessionProvider { GoogleCredentialHelper.awaitRestoredFirebaseSession() },
            pathLockPermissionCheck = { permissionHelper.readPermissionStatus() },
            networkAvailableProvider = {
                if (::connectivityMonitor.isInitialized) connectivityMonitor.isCurrentlyOnline() else true
            },
        )
        repository = defaultRepo
        connectivityMonitor = NetworkConnectivityMonitor(
            context = applicationContext,
            onConnected = {
                defaultRepo.setNetworkOnline(connectivityMonitor.isCurrentlyOnline())
                if (syncInFlight.compareAndSet(false, true)) {
                    syncScope.launch {
                        try {
                            repository.syncWithRenderIfAvailable()
                        } finally {
                            syncInFlight.set(false)
                        }
                    }
                }
            },
            onLost = {
                defaultRepo.setNetworkOnline(connectivityMonitor.isCurrentlyOnline())
            },
        )
        defaultRepo.setNetworkOnline(connectivityMonitor.isCurrentlyOnline())
        connectivityMonitor.start()
    }
}
