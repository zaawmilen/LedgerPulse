package com.ledgerpulse.recon;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** The matching rules, with no database or framework, so they are easy to test. */
public final class Matcher {

    public record Payment(UUID id, String status, BigDecimal amount, String currency, long ageSeconds) {}

    public record Line(UUID paymentId, BigDecimal amount, String currency, long ageSeconds) {}

    public record Break(UUID paymentId, String type, String detail) {}

    private Matcher() {}

    /** Anything younger than graceSeconds may simply still be in flight. */
    public static List<Break> match(List<Payment> payments, List<Line> lines, long graceSeconds) {
        Map<UUID, Line> unmatched = new HashMap<>();
        lines.forEach(l -> unmatched.put(l.paymentId(), l));
        List<Break> breaks = new ArrayList<>();

        for (Payment p : payments) {
            Line line = unmatched.remove(p.id());
            boolean completed = p.status().equals("completed");
            if (line == null) {
                if (completed && p.ageSeconds() >= graceSeconds) {
                    breaks.add(new Break(p.id(), "MISSING_AT_BANK_B",
                            "We posted " + p.amount() + " but Bank B has no record"));
                }
            } else if (!completed) {
                if (p.status().equals("rejected") || line.ageSeconds() >= graceSeconds) {
                    breaks.add(new Break(p.id(), "MISSING_IN_LEDGER",
                            "Bank B settled " + line.amount() + " but our payment is " + p.status()));
                }
            } else if (p.amount().compareTo(line.amount()) != 0 || !p.currency().equals(line.currency())) {
                breaks.add(new Break(p.id(), "AMOUNT_MISMATCH",
                        "Ledger " + p.amount() + " " + p.currency()
                                + ", Bank B " + line.amount() + " " + line.currency()));
            }
        }

        for (Line line : unmatched.values()) {
            if (line.ageSeconds() >= graceSeconds) {
                breaks.add(new Break(line.paymentId(), "MISSING_IN_LEDGER",
                        "Bank B settled " + line.amount() + " for a payment we do not have"));
            }
        }
        return breaks;
    }
}
