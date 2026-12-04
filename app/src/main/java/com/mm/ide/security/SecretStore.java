package com.mm.ide.security;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.SecureRandom;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Hardware-backed Android Keystore AES-256-GCM vault for MiniMax Code's credential encryption secret.
 *
 * <p>MiniMax Code's headless server &amp; CLI (`systemCredentialCipher.ts`) accept a 32-4096 byte
 * {@code MM_CREDENTIAL_SECRET} environment variable instead of requiring a desktop Linux
 * D-Bus / libsecret daemon. This store generates a persistent 64-hex-char (32-byte) master
 * secret on first launch, seals it under AndroidKeyStore AES-256-GCM, and hands the plaintext
 * secret exclusively through {@code ProcessBuilder.environment()} in memory.
 */
public final class SecretStore {

    private static final String TAG = "MM_SecretStore";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "mm_credential_master_v1";
    private static final String PREFS = "mm_secrets";
    private static final String PREF_MASTER_SECRET = "mm_credential_secret_gcm";
    private static final String PREF_MASTER_FALLBACK = "mm_credential_secret_fb";
    private static final int GCM_TAG_BITS = 128;

    private SecretStore() {
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static SecretKey getOrCreateKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
        if (entry instanceof KeyStore.SecretKeyEntry) {
            return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
        }
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        gen.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return gen.generateKey();
    }

    private static String generateRandomHexSecret() {
        byte[] raw = new byte[32];
        new SecureRandom().nextBytes(raw);
        StringBuilder sb = new StringBuilder(64);
        for (byte b : raw) {
            sb.append(String.format("%02x", b & 0xff));
        }
        return sb.toString();
    }

    /**
     * Returns the persistent 64-char master secret for {@code MM_CREDENTIAL_SECRET},
     * creating and sealing a new one under Android Keystore AES-256-GCM on first launch.
     */
    public static synchronized String getOrCreateCredentialSecret(Context ctx) {
        SharedPreferences sp = prefs(ctx);
        String sealed = sp.getString(PREF_MASTER_SECRET, null);
        if (sealed != null && !sealed.isEmpty()) {
            String decrypted = decrypt(sealed);
            if (decrypted != null && decrypted.length() >= 32) {
                return decrypted;
            }
        }
        String fb = sp.getString(PREF_MASTER_FALLBACK, null);
        if (fb != null && fb.length() >= 32) {
            // Upgrade fallback secret into Keystore if Keystore is now usable
            String enc = encrypt(fb);
            if (enc != null) {
                sp.edit().putString(PREF_MASTER_SECRET, enc).remove(PREF_MASTER_FALLBACK).commit();
            }
            return fb;
        }
        String fresh = generateRandomHexSecret();
        String enc = encrypt(fresh);
        if (enc != null) {
            sp.edit().putString(PREF_MASTER_SECRET, enc).remove(PREF_MASTER_FALLBACK).commit();
        } else {
            Log.w(TAG, "Android Keystore unavailable; storing app-private fallback secret");
            sp.edit().putString(PREF_MASTER_FALLBACK, fresh).commit();
        }
        return fresh;
    }

    private static String encrypt(String plaintext) {
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey());
            byte[] iv = cipher.getIV();
            byte[] ct = cipher.doFinal(plaintext.getBytes(StandardCharsets.UTF_8));
            byte[] blob = new byte[1 + iv.length + ct.length];
            blob[0] = (byte) iv.length;
            System.arraycopy(iv, 0, blob, 1, iv.length);
            System.arraycopy(ct, 0, blob, 1 + iv.length, ct.length);
            return Base64.encodeToString(blob, Base64.NO_WRAP);
        } catch (Throwable t) {
            Log.w(TAG, "Keystore encrypt unavailable: " + t.getClass().getSimpleName());
            return null;
        }
    }

    private static String decrypt(String stored) {
        try {
            byte[] blob = Base64.decode(stored, Base64.NO_WRAP);
            int ivLen = blob[0] & 0xff;
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(),
                    new GCMParameterSpec(GCM_TAG_BITS, blob, 1, ivLen));
            byte[] pt = cipher.doFinal(blob, 1 + ivLen, blob.length - 1 - ivLen);
            return new String(pt, StandardCharsets.UTF_8);
        } catch (Throwable t) {
            Log.e(TAG, "Keystore decrypt failed: " + t.getClass().getSimpleName());
            return null;
        }
    }
}
