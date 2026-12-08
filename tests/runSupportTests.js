const path = require("path");
const { spawn } = require("child_process");

const SUPPORT_SUITES = [
	{ file: "support-phase2-models.test.js", label: "Phase 2: Support Models, Indexes & Validation" },
	{ file: "support-phase3-knowledge.test.js", label: "Phase 3: Knowledge Base & Admin Governance" },
	{ file: "support-phase4-gemini.test.js", label: "Phase 4: Support Gemini & Multilingual Engine" },
	{ file: "support-phase5-ui.test.js", label: "Phase 5: Floating Widget & Dedicated /support Hub" },
	{ file: "support-phase6-tickets.test.js", label: "Phase 6: Tickets, Guest Tokens & Admin Console" },
	{ file: "support-phase7-booking.test.js", label: "Phase 7: Booking Support, Cancellation & Refunds" },
	{ file: "support-phase8-notifications.test.js", label: "Phase 8: Email Alerts, Notifications & Analytics" },
	{ file: "support-phase9-e2e-security.test.js", label: "Phase 9: End-to-End Integration, Security & AI Non-Regression" },
	{ file: "support-phase10-host-authority.test.js", label: "Phase 10: Property Host & Admin Resolution Authority + Audit" },
];

function runSingleSuite(suitePath) {
	return new Promise((resolve) => {
		const startedAt = Date.now();
		const child = spawn(process.execPath, [suitePath], {
			cwd: path.join(__dirname, ".."),
			stdio: "inherit",
			env: process.env,
		});
		child.on("close", (code) => {
			resolve({ code: code || 0, elapsedMs: Date.now() - startedAt });
		});
		child.on("error", () => {
			resolve({ code: 1, elapsedMs: Date.now() - startedAt });
		});
	});
}

async function main() {
	console.log("========================================================================");
	console.log("   MANZENIA CUSTOMER SUPPORT SYSTEM: FULL PHASES 2-9 TEST SUITE         ");
	console.log("========================================================================\n");

	const results = [];
	for (const suite of SUPPORT_SUITES) {
		const fullPath = path.join(__dirname, suite.file);
		const res = await runSingleSuite(fullPath);
		results.push({ ...suite, ...res });
		if (res.code !== 0) {
			break;
		}
	}

	console.log("\n========================================================================");
	console.log("   CUSTOMER SUPPORT FULL SUITE SUMMARY                                  ");
	console.log("========================================================================");
	let failed = 0;
	for (const r of results) {
		const ok = r.code === 0;
		if (!ok) failed += 1;
		console.log(`  [${ok ? "PASS" : "FAIL"}] ${r.label} (${r.elapsedMs}ms)`);
	}
	console.log("------------------------------------------------------------------------");
	if (failed > 0 || results.length !== SUPPORT_SUITES.length) {
		console.error("Customer support suite aborted due to test failure.");
		process.exit(1);
	}
	console.log(`ALL ${results.length}/${SUPPORT_SUITES.length} CUSTOMER SUPPORT TEST SUITES PASSED (0 FAILED)`);
	console.log("========================================================================");
}

main();
