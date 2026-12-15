package com.youpi.observer;

/**
 * Single switch for what this observer is allowed to read.
 *
 * The app observes credit notifications posted only by Paytm. SMS and other app notifications
 * are discarded before parsing or network calls.
 */
import java.util.regex.Pattern;

public final class ObserverPolicy {
    private static final Pattern RECEIVED = Pattern.compile("\\b(received|paid you)\\b", Pattern.CASE_INSENSITIVE);
    // Money requests, cashback and unfinished payments mention "received" without paying the merchant.
    private static final Pattern NOT_A_RECEIPT = Pattern.compile("\\b(request|requested|cashback|failed|pending|declined|not received|will be)\\b", Pattern.CASE_INSENSITIVE);

    public static final String PAYTM_PACKAGE = "net.one97.paytm";
    private ObserverPolicy() {}

    public static boolean isObservedPackage(String packageName) {
        return PAYTM_PACKAGE.equals(packageName);
    }

    public static boolean isPaymentReceived(String text) {
        return text != null && RECEIVED.matcher(text).find() && !NOT_A_RECEIPT.matcher(text).find();
    }

    public static boolean isSmsObservationEnabled() {
        return false;
    }
}
