package com.clipp.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assume.assumeTrue;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;

import androidx.core.content.ContextCompat;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;
import androidx.test.platform.app.InstrumentationRegistry;

import java.io.FileNotFoundException;
import java.io.InputStream;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = 31)
public final class BackgroundPeerHostProbeTest {
    @Test
    public void foregroundServiceCanRestartTheBundledPeerEngineWithoutAnActivity() throws Exception {
        observeServiceCycles(0, 2);
    }

    @Test
    public void foregroundServiceExchangesAnAuthenticatedClipOverTheControlledRelay() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NativeAcceptanceTarget.requireIsolated(context.getPackageName());
        try (InputStream fixture = context.getAssets().open("peer-host/relay-fixture.json")) {
            assumeTrue(fixture.read() != -1);
        } catch (FileNotFoundException absent) {
            assumeTrue(false);
        }
        observeServiceCycles(20, 1);
    }

    private void observeServiceCycles(int expected, int cycles) throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        NativeAcceptanceTarget.requireIsolated(context.getPackageName());
        assumeTrue(BuildConfig.PEER_HOST_PROBE);

        Semaphore stopped = new Semaphore(0);
        ArrayBlockingQueue<Integer> result = new ArrayBlockingQueue<>(1);
        BroadcastReceiver receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context ignored, Intent intent) {
                if (BackgroundContinuityService.ACTION_SERVICE_STOPPED.equals(intent.getAction())) {
                    stopped.release();
                } else {
                    result.offer(intent.getIntExtra(BackgroundPeerHostProbe.EXTRA_RESULT, -1));
                }
            }
        };
        Intent service = new Intent(context, BackgroundContinuityService.class);
        IntentFilter filter = new IntentFilter(BackgroundPeerHostProbe.ACTION_RESULT);
        filter.addAction(BackgroundContinuityService.ACTION_SERVICE_STOPPED);
        ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
        try {
            for (int attempt = 0; attempt < cycles; attempt++) {
                assertTrue(BackgroundContinuityService.persistEnabled(context, true));
                ContextCompat.startForegroundService(context,
                    service.setAction(BackgroundContinuityService.ACTION_START));
                assertEquals(Integer.valueOf(expected), result.poll(30, TimeUnit.SECONDS));
                context.startService(service.setAction(BackgroundContinuityService.ACTION_STOP));
                assertTrue("The service should stop before another opt-in",
                    stopped.tryAcquire(5, TimeUnit.SECONDS));
            }
        } finally {
            context.stopService(service);
            BackgroundContinuityService.persistEnabled(context, false);
            context.unregisterReceiver(receiver);
        }
    }
}
