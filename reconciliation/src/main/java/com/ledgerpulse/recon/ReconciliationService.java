package com.ledgerpulse.recon;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Reads payments, stores Bank B's statement and records breaks.
 *  It never writes to the ledger: it reports, people decide. */
@Service
public class ReconciliationService {

    private static final long GRACE_SECONDS = 15;

    // Payments made before this feature existed have no statement lines.
    private static final String SINCE =
            "(SELECT applied_at FROM schema_migrations WHERE filename = '0007_reconciliation.sql')";

    private final JdbcTemplate jdbc;

    public ReconciliationService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** A redelivered line is ignored by the primary key. */
    @KafkaListener(topics = "bankb.statement", groupId = "reconciliation")
    public void onStatementLine(String json) {
        jdbc.update("""
                INSERT INTO bankb_statement_lines (payment_id, end_to_end_id, amount, currency)
                SELECT (j->>'paymentId')::uuid, j->>'endToEndId',
                       (j->>'amount')::numeric, j->>'currency'
                FROM (SELECT ?::jsonb AS j) x
                ON CONFLICT (payment_id) DO NOTHING
                """, json);
    }

    @Scheduled(fixedDelay = 5000)
    @Transactional
    public void reconcile() {
        List<Matcher.Payment> payments = jdbc.query(
                "SELECT payment_id, status, amount, currency, "
                        + "EXTRACT(EPOCH FROM now() - updated_at)::bigint AS age "
                        + "FROM payments WHERE created_at >= " + SINCE,
                (rs, n) -> new Matcher.Payment(
                        rs.getObject("payment_id", UUID.class), rs.getString("status"),
                        rs.getBigDecimal("amount"), rs.getString("currency"), rs.getLong("age")));
        List<Matcher.Line> lines = jdbc.query(
                "SELECT payment_id, amount, currency, "
                        + "EXTRACT(EPOCH FROM now() - received_at)::bigint AS age "
                        + "FROM bankb_statement_lines",
                (rs, n) -> new Matcher.Line(
                        rs.getObject("payment_id", UUID.class),
                        rs.getBigDecimal("amount"), rs.getString("currency"), rs.getLong("age")));

        // Clear everything, then reopen what is still wrong. One transaction,
        // so readers never see the in-between state.
        jdbc.update("UPDATE recon_breaks SET status = 'cleared' WHERE status = 'open'");
        for (Matcher.Break b : Matcher.match(payments, lines, GRACE_SECONDS)) {
            jdbc.update("""
                    INSERT INTO recon_breaks (payment_id, type, detail) VALUES (?, ?, ?)
                    ON CONFLICT (payment_id, type)
                    DO UPDATE SET status = 'open', detail = EXCLUDED.detail
                    """, b.paymentId(), b.type(), b.detail());
        }
    }

    public List<Map<String, Object>> openBreaks() {
        return jdbc.queryForList(
                "SELECT payment_id, type, detail, detected_at FROM recon_breaks b "
                        + "WHERE status = 'open' AND NOT EXISTS ("
                        + "SELECT 1 FROM approval_requests a WHERE a.status = 'approved' "
                        + "AND a.subject = 'break:' || b.payment_id || ':' || b.type) "
                        + "ORDER BY break_id DESC");
    }
}
