package com.clipp.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Handler;
import android.os.PowerManager;

import androidx.core.content.ContextCompat;

import java.util.function.BiConsumer;

/** Observes the default network used by the worker, even when no Activity is alive. */
final class ServicePeerNetworkActivity implements AutoCloseable {
    private final Context context;
    private final Handler handler;
    private final BiConsumer<String, Boolean> publish;
    private final ConnectivityManager connectivity;
    private final PowerManager power;
    private final Runnable refresh = this::refresh;
    private boolean observing;
    private boolean callbackRegistered;
    private boolean receiverRegistered;
    private String previousActivity;
    private Network previousNetwork;

    private final ConnectivityManager.NetworkCallback networkCallback = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network network) { postRefresh(); }
        @Override public void onLost(Network network) { postRefresh(); }
    };

    private final BroadcastReceiver deviceReceiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { postRefresh(); }
    };

    ServicePeerNetworkActivity(Context context, Handler handler, BiConsumer<String, Boolean> publish) {
        this.context = context;
        this.handler = handler;
        this.publish = publish;
        this.connectivity = context.getSystemService(ConnectivityManager.class);
        this.power = context.getSystemService(PowerManager.class);
    }

    void start() {
        observing = true;
        if (connectivity != null) {
            try {
                connectivity.registerDefaultNetworkCallback(networkCallback, handler);
                callbackRegistered = true;
            } catch (RuntimeException unavailable) {
                // If Android cannot supply callbacks, keep normal bounded retry available.
            }
        }
        IntentFilter filter = new IntentFilter();
        filter.addAction(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        filter.addAction(Intent.ACTION_POWER_CONNECTED);
        filter.addAction(Intent.ACTION_POWER_DISCONNECTED);
        ContextCompat.registerReceiver(context, deviceReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
        receiverRegistered = true;
        refresh();
    }

    private void postRefresh() {
        if (!observing) return;
        handler.removeCallbacks(refresh);
        handler.post(refresh);
    }

    private void refresh() {
        if (!observing) return;
        // Run outside the individual callback so losing an old network during a
        // handover does not override an already available default replacement.
        boolean networkKnown = false;
        Network currentNetwork = null;
        if (callbackRegistered) {
            try {
                currentNetwork = connectivity.getActiveNetwork();
                networkKnown = true;
            } catch (SecurityException unavailable) {
                // Do not treat missing network evidence as confirmed offline.
            }
        }
        boolean routeChanged = networkKnown && currentNetwork != null
            && previousNetwork != null && !currentNetwork.equals(previousNetwork);
        if (networkKnown) previousNetwork = currentNetwork;
        boolean interactive = power == null || power.isInteractive();
        String activity = networkKnown && currentNetwork == null
            ? "offline" : interactive ? "active" : "quiet";
        if (activity.equals(previousActivity) && !routeChanged) return;
        previousActivity = activity;
        publish.accept(activity, routeChanged);
    }

    @Override public void close() {
        observing = false;
        handler.removeCallbacks(refresh);
        if (receiverRegistered) {
            receiverRegistered = false;
            context.unregisterReceiver(deviceReceiver);
        }
        if (callbackRegistered) {
            callbackRegistered = false;
            connectivity.unregisterNetworkCallback(networkCallback);
        }
    }
}
