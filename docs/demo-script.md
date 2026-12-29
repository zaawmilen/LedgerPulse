# Five-minute demo

Before you start: services running, a fresh browser tab, "New demo accounts".

| Time | Do | Say |
|------|----|-----|
| 0:00 | Show the diagram in the README | "The ledger is the only thing that moves money." |
| 0:30 | Pay (accepted), then Resend last request | "A retry returns the same payment. No second charge." |
| 1:15 | Pay, reply lost; then Inquire after 10s | "Unknown is not failed, so the money stays held." |
| 2:00 | Large payment; Approve as Alice, then as Bob | "The person who starts it can't approve it." |
| 3:00 | Amount differs; wait 20s; Explain | "A Java service finds the break. The AI explains it but can't touch it." |
| 4:00 | Propose resolution; approve as another user; show audit trail | "Every step and refusal is recorded." |
| 4:40 | Close | "At real scale I'd add authentication, more partitions and failover." |

Questions to prepare:

- Why double-entry instead of updating a balance?
- What if the reply is lost after Bank B accepts?
- How do you avoid publishing an event for a rolled-back transaction?
- How would you know the assistant is wrong?
- Where does this differ from a real bank?
