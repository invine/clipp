package com.clipp.app;

import android.os.Bundle;
import android.os.Build;
import android.content.res.Configuration;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.webkit.WebSettings;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import android.webkit.WebViewRenderProcess;
import android.webkit.WebViewRenderProcessClient;
import android.content.Intent;
import android.net.Uri;
import androidx.browser.customtabs.CustomTabsIntent;
import com.getcapacitor.JSObject;
import java.lang.ref.WeakReference;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    private static volatile boolean activityOwnedRuntimeAvailable;
    private static NativeIdentityResetFence activityResetFence;
    private static WeakReference<MainActivity> current = new WeakReference<>(null);
    private boolean resumed;
    private static final float BODY_TEXT_REFERENCE = 16f;

    public static boolean hasActivityOwnedRuntime() {
        return activityOwnedRuntimeAvailable && activityResetFence != null && !activityResetFence.isBlocked();
    }

    static boolean isClipboardCaptureEligible() {
        MainActivity activity = current.get();
        return activity != null && activity.resumed && activity.hasWindowFocus() && hasActivityOwnedRuntime();
    }

    static boolean openRelayBrowser(Uri url) {
        MainActivity activity = current.get();
        if (activity == null || !activity.resumed || !hasActivityOwnedRuntime()) return false;
        new CustomTabsIntent.Builder().build().launchUrl(activity, url);
        return true;
    }

    static JSObject peerActivityState() {
        MainActivity activity = current.get();
        JSObject event = new JSObject();
        event.put("resumed", activity != null && activity.resumed);
        event.put("windowFocused", activity != null && activity.hasWindowFocus());
        return event;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        activityResetFence = NativeIdentityResetFence.forContext(this);
        boolean resetBlocked = activityResetFence.isBlocked();
        if (resetBlocked) stopService(new Intent(this, BackgroundContinuityService.class));
        registerPlugin(BackgroundContinuityPlugin.class);
        registerPlugin(TroubleshootingLogsPlugin.class);
        registerPlugin(ManagedRelayPlugin.class);
        registerPlugin(HostGeometryPlugin.class);
        registerPlugin(HostTaskInputPlugin.class);
        registerPlugin(IdentityResetStoragePlugin.class);
        registerPlugin(ServicePeerEnginePlugin.class);
        registerPlugin(ServicePeerStoragePlugin.class);
        if (BuildConfig.CONTINUITY_TRACE) {
            ContinuityHeartbeatTrace.record(this, ContinuityHeartbeatTrace.Stage.ACTIVITY_CREATED, 0);
            bridgeBuilder.addWebViewListener(new WebViewListener() {
                @Override
                public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    ContinuityHeartbeatTrace.record(MainActivity.this, detail.didCrash()
                        ? ContinuityHeartbeatTrace.Stage.RENDERER_CRASHED : ContinuityHeartbeatTrace.Stage.RENDERER_KILLED, 0);
                    return false;
                }
            });
        }
        super.onCreate(savedInstanceState);
        if (BuildConfig.CONTINUITY_TRACE && Build.VERSION.SDK_INT >= 29 && getBridge() != null) {
            getBridge().getWebView().setWebViewRenderProcessClient(new WebViewRenderProcessClient() {
                @Override
                public void onRenderProcessUnresponsive(WebView view, WebViewRenderProcess renderer) {
                    ContinuityHeartbeatTrace.record(MainActivity.this, ContinuityHeartbeatTrace.Stage.RENDERER_UNRESPONSIVE, 0);
                }

                @Override
                public void onRenderProcessResponsive(WebView view, WebViewRenderProcess renderer) {
                    ContinuityHeartbeatTrace.record(MainActivity.this, ContinuityHeartbeatTrace.Stage.RENDERER_RESPONSIVE, 0);
                }
            });
        }
        applyNativeTextPreference();
        activityOwnedRuntimeAvailable = true;
        current = new WeakReference<>(this);
    }

    @Override
    public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration); // Retain Capacitor's plugin forwarding.
        applyNativeTextPreference();
    }

    /** One WebView percentage anchored to the UI's 16px body reference.
     * Native SP conversion respects the current platform preference, including nonlinear
     * scaling. A global WebView percentage does not reproduce that curve at every CSS size.
     * This activity owns text scaling; the renderer/geometry plugin never scale it again. */
    private void applyNativeTextPreference() {
        if (getBridge() == null) return;
        DisplayMetrics metrics = getResources().getDisplayMetrics();
        float preferredPx = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, BODY_TEXT_REFERENCE, metrics);
        float unscaledPx = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, BODY_TEXT_REFERENCE, metrics);
        int percent = Math.round(100f * preferredPx / unscaledPx);
        WebSettings settings = getBridge().getWebView().getSettings();
        if (settings.getTextZoom() != percent) settings.setTextZoom(percent);
    }

    @Override
    public void onResume() {
        super.onResume();
        resumed = true;
        ServicePeerEngine.signalActive("activityState", peerActivityState());
    }

    @Override
    public void onPause() {
        resumed = false;
        ServicePeerEngine.signalActive("activityState", peerActivityState());
        super.onPause();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        ServicePeerEngine.signalActive("activityState", peerActivityState());
    }

    @Override
    public void onDestroy() {
        if (current.get() == this) {
            current.clear();
            activityOwnedRuntimeAvailable = false;
        }
        if (isFinishing() && ServicePeerEngine.active() == null) {
            stopService(new Intent(this, BackgroundContinuityService.class));
        }
        super.onDestroy();
    }
}
