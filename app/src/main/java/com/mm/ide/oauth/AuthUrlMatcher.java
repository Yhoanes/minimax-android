package com.mm.ide.oauth;

import android.net.Uri;

import java.util.Locale;

/** Recognizes MiniMax (Global & CN) and third-party OAuth URLs that must open in Chrome Custom Tabs. */
public final class AuthUrlMatcher {

    public boolean isAuthUrl(String url) {
        if (url == null) {
            return false;
        }
        Uri uri;
        try {
            uri = Uri.parse(url);
        } catch (Exception e) {
            return false;
        }
        String scheme = uri.getScheme();
        if (scheme == null
                || (!scheme.equalsIgnoreCase("http") && !scheme.equalsIgnoreCase("https"))) {
            return false;
        }
        String host = uri.getHost();
        if (host == null) {
            return false;
        }
        host = host.toLowerCase(Locale.US);
        String path = uri.getPath();
        if (path == null) {
            path = "";
        }

        // MiniMax Global & Mainland China OAuth / Device Authorization / Login endpoints
        if (host.equals("minimax.io") || host.endsWith(".minimax.io")
                || host.equals("minimaxi.com") || host.endsWith(".minimaxi.com")
                || host.equals("minimax.chat") || host.endsWith(".minimax.chat")
                || host.equals("hailuo.ai") || host.endsWith(".hailuo.ai")
                || host.equals("hailuoai.com") || host.endsWith(".hailuoai.com")) {
            return path.contains("oauth") || path.contains("login") || path.contains("authorize")
                    || path.contains("auth") || path.contains("device") || path.contains("verify")
                    || path.contains("passport") || path.contains("sso");
        }
        if (host.equals("accounts.google.com") || host.endsWith(".accounts.google.com")
                || host.equals("accounts.googleusercontent.com")
                || host.equals("oauth2.googleapis.com")
                || host.equals("auth.openai.com")
                || host.equals("login.microsoftonline.com")
                || host.endsWith(".feishu.cn")
                || host.endsWith(".larksuite.com")) {
            return true;
        }
        if ((host.equals("google.com") || host.endsWith(".google.com"))
                && path.contains("/o/oauth2")) {
            return true;
        }
        if (host.equals("github.com") && path.startsWith("/login/")) {
            return true;
        }
        return false;
    }
}
