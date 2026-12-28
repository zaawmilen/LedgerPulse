package com.ledgerpulse.recon;

import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class BreaksController {

    private final ReconciliationService service;

    public BreaksController(ReconciliationService service) {
        this.service = service;
    }

    @GetMapping("/breaks")
    public List<Map<String, Object>> breaks() {
        return service.openBreaks();
    }
}
