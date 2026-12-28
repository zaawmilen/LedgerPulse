package com.ledgerpulse.recon;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.math.BigDecimal;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class MatcherTest {

    private final UUID id = UUID.randomUUID();

    private Matcher.Payment payment(String status, long age) {
        return new Matcher.Payment(id, status, new BigDecimal("25.0000"), "USD", age);
    }

    private Matcher.Line line(String amount, long age) {
        return new Matcher.Line(id, new BigDecimal(amount), "USD", age);
    }

    private List<String> types(List<Matcher.Payment> p, List<Matcher.Line> l) {
        return Matcher.match(p, l, 15).stream().map(Matcher.Break::type).toList();
    }

    @Test
    void matchingAmountsAreNotABreak() {
        assertEquals(List.of(), types(List.of(payment("completed", 60)), List.of(line("25.00", 60))));
    }

    @Test
    void differentAmountIsFlagged() {
        assertEquals(List.of("AMOUNT_MISMATCH"),
                types(List.of(payment("completed", 60)), List.of(line("26.00", 60))));
    }

    @Test
    void missingLineIsFlaggedOnlyAfterTheGracePeriod() {
        assertEquals(List.of(), types(List.of(payment("completed", 5)), List.of()));
        assertEquals(List.of("MISSING_AT_BANK_B"), types(List.of(payment("completed", 60)), List.of()));
    }

    @Test
    void lineWeCannotExplainIsFlagged() {
        assertEquals(List.of("MISSING_IN_LEDGER"), types(List.of(), List.of(line("25.00", 60))));
        assertEquals(List.of("MISSING_IN_LEDGER"),
                types(List.of(payment("rejected", 60)), List.of(line("25.00", 0))));
        assertEquals(List.of(), types(List.of(payment("pending", 0)), List.of(line("25.00", 0))));
    }
}
