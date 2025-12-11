#!/usr/bin/env node
import express from 'express';
import cors from 'cors';
const app = express();
app.use(cors());
app.use(express.json());
// Tool definitions
const tools = [
    {
        name: "classify_intent",
        description: "Understand what the customer wants (loan inquiry, document upload, question, etc.)",
        inputSchema: {
            type: "object",
            properties: {
                message: { type: "string", description: "What the customer said" },
                stage: { type: "string", description: "Current conversation stage" }
            },
            required: ["message"]
        }
    },
    {
        name: "extract_information",
        description: "Pull out specific info from customer's message (phone, loan amount, business type, etc.)",
        inputSchema: {
            type: "object",
            properties: {
                message: { type: "string", description: "Customer's message" },
                expected_fields: {
                    type: "array",
                    items: { type: "string" },
                    description: "Fields to extract: phone, loan_amount, business_type, business_vintage, monthly_turnover, etc."
                }
            },
            required: ["message", "expected_fields"]
        }
    },
    {
        name: "fuzzy_match_names",
        description: "Match names with spelling differences (handles Indian name variations)",
        inputSchema: {
            type: "object",
            properties: {
                reference_name: { type: "string", description: "Name on record" },
                comparison_names: { type: "array", items: { type: "string" }, description: "Names to compare" },
                threshold: { type: "number", default: 0.7, description: "Match threshold 0-1" }
            },
            required: ["reference_name", "comparison_names"]
        }
    },
    {
        name: "check_completeness",
        description: "Check if we have all required information/documents",
        inputSchema: {
            type: "object",
            properties: {
                required_items: { type: "array", items: { type: "string" } },
                collected_items: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            item: { type: "string" },
                            status: { type: "string", enum: ["collected", "verified", "missing", "pending"] }
                        }
                    }
                }
            },
            required: ["required_items", "collected_items"]
        }
    }
];
// Tool implementations
function classifyIntent(args) {
    const { message, stage } = args;
    const lower = message.toLowerCase();
    let intent = 'general_query';
    let confidence = 0.6;
    let subIntent = null;
    if (lower.includes('loan') || lower.includes('money') || lower.includes('fund') || lower.includes('borrow')) {
        intent = 'loan_inquiry';
        confidence = 0.9;
        subIntent = lower.includes('working') ? 'working_capital' : 'general';
    }
    else if (lower.includes('document') || lower.includes('upload') || lower.includes('send') || lower.includes('attach')) {
        intent = 'document_submission';
        confidence = 0.85;
    }
    else if (lower.includes('how') || lower.includes('what') || lower.includes('when') || lower.includes('?')) {
        intent = 'question';
        confidence = 0.8;
    }
    return {
        intent,
        confidence,
        sub_intent: subIntent,
        next_action: intent === 'loan_inquiry' ? 'gather_details' : 'clarify'
    };
}
function extractInformation(args) {
    const { message, expected_fields } = args;
    const extracted = {};
    const patterns = {
        phone: /\b[6-9]\d{9}\b/,
        pan: /\b[A-Z]{5}[0-9]{4}[A-Z]\b/,
        email: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/,
        loan_amount: /\b(\d+)\s*(lakh|lac|thousand|k|cr|crore|rupees?|rs\.?|₹)?\b/i,
        business_vintage: /\b(\d+)\s*(years?|yr|yrs)\b/i,
        monthly_turnover: /\b(?:turnover|revenue|sales).*?(\d+)\s*(lakh|lac|cr|crore|thousand|k)?\b/i
    };
    for (const field of expected_fields) {
        if (patterns[field]) {
            const match = message.match(patterns[field]);
            if (match) {
                let value = match[1] || match[0];
                if (field === 'loan_amount' || field === 'monthly_turnover') {
                    const num = parseFloat(match[1]);
                    const unit = (match[2] || '').toLowerCase();
                    if (unit.includes('cr') || unit.includes('crore'))
                        value = num * 10000000;
                    else if (unit.includes('lakh') || unit.includes('lac'))
                        value = num * 100000;
                    else if (unit.includes('thousand') || unit.includes('k'))
                        value = num * 1000;
                    else
                        value = num;
                }
                extracted[field] = {
                    value: value,
                    confidence: 0.85,
                    raw: match[0]
                };
            }
        }
    }
    // Business type extraction
    if (expected_fields.includes('business_type')) {
        const businessTypes = {
            'shop': 'retail_shop',
            'store': 'retail_shop',
            'retail': 'retail',
            'restaurant': 'restaurant',
            'cafe': 'restaurant',
            'manufacturing': 'manufacturing',
            'factory': 'manufacturing',
            'service': 'services',
            'trading': 'trading'
        };
        for (const [keyword, type] of Object.entries(businessTypes)) {
            if (message.toLowerCase().includes(keyword)) {
                extracted.business_type = { value: type, confidence: 0.8 };
                break;
            }
        }
    }
    return {
        extracted_data: extracted,
        fields_found: Object.keys(extracted),
        fields_missing: expected_fields.filter((f) => !extracted[f])
    };
}
function fuzzyMatchNames(args) {
    const { reference_name, comparison_names, threshold = 0.7 } = args;
    const levenshtein = (a, b) => {
        const matrix = [];
        for (let i = 0; i <= b.length; i++)
            matrix[i] = [i];
        for (let j = 0; j <= a.length; j++)
            matrix[0][j] = j;
        for (let i = 1; i <= b.length; i++) {
            for (let j = 1; j <= a.length; j++) {
                if (b.charAt(i - 1) === a.charAt(j - 1)) {
                    matrix[i][j] = matrix[i - 1][j - 1];
                }
                else {
                    matrix[i][j] = Math.min(matrix[i - 1][j - 1] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j] + 1);
                }
            }
        }
        return matrix[b.length][a.length];
    };
    const normalize = (s) => s.toLowerCase().replace(/[^a-z\s]/g, '').trim();
    const s1 = normalize(reference_name);
    const matches = comparison_names.map((name) => {
        const s2 = normalize(name);
        const distance = levenshtein(s1, s2);
        const maxLen = Math.max(s1.length, s2.length);
        const score = 1 - (distance / maxLen);
        return {
            name: name,
            score: score,
            match: score >= threshold,
            reasons: score > 0.9 ? ["Very similar"] : score > 0.8 ? ["Likely same"] : ["Possible match"]
        };
    });
    matches.sort((a, b) => b.score - a.score);
    return {
        best_match: matches[0],
        all_matches: matches.filter((m) => m.match),
        no_match_found: matches.every((m) => !m.match)
    };
}
function checkCompleteness(args) {
    const { required_items, collected_items } = args;
    const statusMap = new Map(collected_items.map((item) => [item.item, item.status]));
    const result = {
        complete: true,
        verified: [],
        missing: [],
        pending: []
    };
    for (const item of required_items) {
        const status = statusMap.get(item);
        if (!status || status === "missing") {
            result.missing.push(item);
            result.complete = false;
        }
        else if (status === "pending") {
            result.pending.push(item);
            result.complete = false;
        }
        else if (status === "verified") {
            result.verified.push(item);
        }
    }
    const completion = Math.round((result.verified.length / required_items.length) * 100);
    return {
        ...result,
        completion_percentage: completion,
        can_proceed: result.missing.length === 0 && result.pending.length === 0,
        next_action: result.missing.length > 0 ? `Request: ${result.missing.join(", ")}` : "Ready"
    };
}
async function handleToolCall(name, args) {
    switch (name) {
        case "classify_intent":
            return classifyIntent(args);
        case "extract_information":
            return extractInformation(args);
        case "fuzzy_match_names":
            return fuzzyMatchNames(args);
        case "check_completeness":
            return checkCompleteness(args);
        default:
            throw new Error(`Unknown tool: ${name}`);
    }
}
// HTTP endpoints
app.get('/', (req, res) => {
    res.json({
        service: 'Francis Skills MCP Server',
        status: 'running',
        tools: tools.length,
        endpoints: {
            health: '/health',
            tools: '/tools',
            execute: '/tools/:toolName'
        }
    });
});
app.get('/health', (req, res) => {
    res.json({ status: 'ok', tools: tools.length, timestamp: new Date().toISOString() });
});
app.get('/tools', (req, res) => {
    res.json({ tools });
});
app.post('/tools/:toolName', async (req, res) => {
    try {
        const { toolName } = req.params;
        const args = req.body;
        console.log(`Executing tool: ${toolName}`, args);
        const result = await handleToolCall(toolName, args);
        res.json({ success: true, result });
    }
    catch (error) {
        console.error('Tool execution error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`🚀 Francis MCP server running on port ${PORT}`);
    console.log(`📦 ${tools.length} tools available`);
});
