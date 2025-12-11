#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
// Tool definitions - These are Francis's skills!
const tools = [
    {
        name: "classify_intent",
        description: "Understand what the customer wants (loan inquiry, document upload, question, etc.)",
        inputSchema: {
            type: "object",
            properties: {
                message: { type: "string", description: "What the customer said" },
                stage: { type: "string", description: "Where we are in the conversation" }
            },
            required: ["message"]
        }
    },
    {
        name: "extract_information",
        description: "Pull out specific info from customer's message (phone number, loan amount, etc.)",
        inputSchema: {
            type: "object",
            properties: {
                message: { type: "string", description: "What the customer said" },
                expected_fields: {
                    type: "array",
                    items: { type: "string" },
                    description: "What info we're looking for (phone, loan_amount, business_type, etc.)"
                }
            },
            required: ["message", "expected_fields"]
        }
    },
    {
        name: "generate_response",
        description: "Create a friendly reply to the customer",
        inputSchema: {
            type: "object",
            properties: {
                intent: { type: "string", description: "What they want" },
                extracted_data: { type: "object", description: "Info we extracted" },
                missing_fields: { type: "array", items: { type: "string" }, description: "Info we still need" },
                stage: { type: "string", description: "Conversation stage" }
            },
            required: ["intent", "stage"]
        }
    },
    {
        name: "classify_document",
        description: "Figure out what type of document was uploaded (PAN card, Aadhaar, bank statement, etc.)",
        inputSchema: {
            type: "object",
            properties: {
                ocr_text: { type: "string", description: "Text extracted from the document" },
                filename: { type: "string", description: "Name of the file (optional)" }
            },
            required: ["ocr_text"]
        }
    },
    {
        name: "extract_document_data",
        description: "Pull specific info from a document (PAN number, name, date of birth, etc.)",
        inputSchema: {
            type: "object",
            properties: {
                ocr_text: { type: "string", description: "Text from document" },
                document_type: { type: "string", enum: ["pan_card", "aadhaar", "gst_certificate", "bank_statement"] }
            },
            required: ["ocr_text", "document_type"]
        }
    },
    {
        name: "fuzzy_match_names",
        description: "Match names even with spelling differences (Sankalp vs Sankelp)",
        inputSchema: {
            type: "object",
            properties: {
                reference_name: { type: "string", description: "Name we have on record" },
                comparison_names: { type: "array", items: { type: "string" }, description: "Names to compare" },
                threshold: { type: "number", default: 0.7, description: "How similar they need to be (0-1)" }
            },
            required: ["reference_name", "comparison_names"]
        }
    },
    {
        name: "check_completeness",
        description: "Check if we have all required documents/info",
        inputSchema: {
            type: "object",
            properties: {
                required_items: { type: "array", items: { type: "string" }, description: "What we need" },
                collected_items: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            item: { type: "string" },
                            status: { type: "string", enum: ["collected", "verified", "missing", "pending"] }
                        }
                    },
                    description: "What we have"
                }
            },
            required: ["required_items", "collected_items"]
        }
    }
];
// The actual code that runs when each tool is called
async function handleToolCall(name, args) {
    switch (name) {
        case "classify_intent":
            return classifyIntent(args);
        case "extract_information":
            return extractInformation(args);
        case "generate_response":
            return generateResponse(args);
        case "classify_document":
            return classifyDocument(args);
        case "extract_document_data":
            return extractDocumentData(args);
        case "fuzzy_match_names":
            return fuzzyMatchNames(args);
        case "check_completeness":
            return checkCompleteness(args);
        default:
            throw new Error(`Unknown tool: ${name}`);
    }
}
// TOOL 1: Figure out what customer wants
function classifyIntent(args) {
    const { message, stage } = args;
    const lower = message.toLowerCase();
    // Look for keywords
    if (lower.includes('loan') || lower.includes('money') || lower.includes('fund') || lower.includes('borrow')) {
        return {
            intent: "loan_inquiry",
            confidence: 0.9,
            sub_intent: lower.includes('working') ? 'working_capital' : 'general',
            next_action: "gather_details"
        };
    }
    if (lower.includes('document') || lower.includes('upload') || lower.includes('send') || lower.includes('attach')) {
        return {
            intent: "document_submission",
            confidence: 0.85,
            next_action: "process_document"
        };
    }
    if (lower.includes('how') || lower.includes('what') || lower.includes('when') || lower.includes('?')) {
        return {
            intent: "question",
            confidence: 0.8,
            next_action: "provide_information"
        };
    }
    return {
        intent: "general_query",
        confidence: 0.6,
        next_action: "clarify"
    };
}
// TOOL 2: Extract info from message
function extractInformation(args) {
    const { message, expected_fields } = args;
    const extracted = {};
    // Patterns to look for
    const patterns = {
        phone: /\b[6-9]\d{9}\b/,
        pan: /\b[A-Z]{5}[0-9]{4}[A-Z]\b/,
        email: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/,
        loan_amount: /\b(\d+)\s*(lakh|lac|thousand|k|cr|crore|rupees?|rs\.?|₹)?\b/i,
        business_vintage: /\b(\d+)\s*(years?|yr|yrs)\b/i,
        monthly_turnover: /\b(?:turnover|revenue|sales).*?(\d+)\s*(lakh|lac|cr|crore|thousand|k)?\b/i
    };
    // Check each field
    for (const field of expected_fields) {
        if (patterns[field]) {
            const match = message.match(patterns[field]);
            if (match) {
                let value = match[1] || match[0];
                // Convert amounts to numbers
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
    return {
        extracted_data: extracted,
        fields_found: Object.keys(extracted),
        fields_missing: expected_fields.filter((f) => !extracted[f])
    };
}
// TOOL 3: Generate response
function generateResponse(args) {
    const { intent, extracted_data, missing_fields, stage } = args;
    let message = "";
    if (intent === "loan_inquiry" && stage === "initial") {
        message = "Great! I can help you with a business loan. ";
        if (missing_fields?.includes('business_type')) {
            message += "What type of business do you run?";
        }
        else if (missing_fields?.includes('business_vintage')) {
            message += "How long has your business been operating?";
        }
        else if (missing_fields?.includes('monthly_turnover')) {
            message += "What is your approximate monthly turnover?";
        }
        else if (missing_fields?.includes('loan_amount')) {
            message += "How much funding are you looking for?";
        }
        else {
            message += "Let me help you with the next steps.";
        }
    }
    else if (intent === "document_submission") {
        message = "Perfect! I've received your document. Let me process it quickly.";
    }
    else {
        message = "I understand. How can I help you further?";
    }
    return {
        message: message,
        next_expected: missing_fields?.[0] || "general",
        tone: "friendly"
    };
}
// TOOL 4: Classify document
function classifyDocument(args) {
    const { ocr_text, filename } = args;
    const text = ocr_text.toLowerCase();
    const patterns = {
        pan_card: [/permanent account number/i, /income tax department/i, /\b[A-Z]{5}[0-9]{4}[A-Z]\b/],
        aadhaar: [/unique identification/i, /uidai/i, /\b\d{4}\s*\d{4}\s*\d{4}\b/],
        gst_certificate: [/gstin/i, /goods and services tax/i, /\b\d{2}[A-Z]{5}\d{4}[A-Z]\d[A-Z]\d\b/],
        bank_statement: [/account statement/i, /transaction/i, /opening balance/i, /closing balance/i]
    };
    let bestMatch = { type: "unknown", confidence: 0 };
    for (const [docType, docPatterns] of Object.entries(patterns)) {
        let score = 0;
        for (const pattern of docPatterns) {
            if (pattern.test(text))
                score += 0.35;
        }
        if (filename?.toLowerCase().includes(docType.split('_')[0])) {
            score += 0.1;
        }
        if (score > bestMatch.confidence) {
            bestMatch = { type: docType, confidence: Math.min(score, 1.0) };
        }
    }
    return {
        document_type: bestMatch.type,
        confidence: bestMatch.confidence,
        requires_manual_review: bestMatch.confidence < 0.7
    };
}
// TOOL 5: Extract data from document
function extractDocumentData(args) {
    const { ocr_text, document_type } = args;
    const extractors = {
        pan_card: (text) => {
            const pan = text.match(/\b([A-Z]{5}[0-9]{4}[A-Z])\b/)?.[1];
            const name = text.match(/name[:\s]*([A-Z\s]+)/i)?.[1]?.trim();
            const dob = text.match(/(\d{2}[\/\-]\d{2}[\/\-]\d{4})/)?.[1];
            return {
                extracted: { pan_number: pan, name: name, dob: dob },
                confidence: { pan_number: pan ? 0.99 : 0, name: name ? 0.85 : 0, dob: dob ? 0.8 : 0 }
            };
        },
        aadhaar: (text) => {
            const aadhaar = text.match(/\b(\d{4})\s*(\d{4})\s*(\d{4})\b/);
            const name = text.match(/name[:\s]*([A-Z\s]+)/i)?.[1]?.trim();
            const dob = text.match(/dob[:\s]*(\d{2}[\/\-]\d{2}[\/\-]\d{4})/i)?.[1];
            return {
                extracted: {
                    aadhaar_number: aadhaar ? `${aadhaar[1]} ${aadhaar[2]} ${aadhaar[3]}` : null,
                    name: name,
                    dob: dob
                },
                confidence: { aadhaar_number: aadhaar ? 0.95 : 0, name: name ? 0.85 : 0, dob: dob ? 0.8 : 0 }
            };
        },
        gst_certificate: (text) => {
            const gstin = text.match(/\b(\d{2}[A-Z]{5}\d{4}[A-Z]\d[A-Z]\d)\b/)?.[1];
            const businessName = text.match(/legal\s*name[:\s]*([A-Z\s&]+)/i)?.[1]?.trim();
            return {
                extracted: { gstin: gstin, business_name: businessName },
                confidence: { gstin: gstin ? 0.99 : 0, business_name: businessName ? 0.8 : 0 }
            };
        },
        bank_statement: (text) => {
            const account = text.match(/account\s*(?:no|number)[:\s]*(\d+)/i)?.[1];
            const ifsc = text.match(/ifsc[:\s]*([A-Z]{4}\d{7})/i)?.[1];
            return {
                extracted: { account_number: account, ifsc_code: ifsc },
                confidence: { account_number: account ? 0.9 : 0, ifsc_code: ifsc ? 0.95 : 0 }
            };
        }
    };
    const extractor = extractors[document_type];
    if (!extractor) {
        return { error: `No extractor for ${document_type}` };
    }
    return extractor(ocr_text);
}
// TOOL 6: Match names with spelling differences
function fuzzyMatchNames(args) {
    const { reference_name, comparison_names, threshold = 0.7 } = args;
    // Calculate how different two strings are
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
// TOOL 7: Check if everything is collected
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
// Create the MCP server
const server = new Server({
    name: "francis-skills-mcp",
    version: "0.1.0",
}, {
    capabilities: {
        tools: {},
    },
});
// When N8N asks "what tools do you have?", return the list
server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools };
});
// When N8N says "run this tool", execute it
server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
        const result = await handleToolCall(request.params.name, request.params.arguments);
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify(result, null, 2)
                }
            ]
        };
    }
    catch (error) {
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify({ error: error.message }, null, 2)
                }
            ],
            isError: true
        };
    }
});
// Start the server
async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("Francis Skills MCP server running!");
}
main().catch((error) => {
    console.error("Error starting server:", error);
    process.exit(1);
});
