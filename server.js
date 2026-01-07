// server.js (ESM)
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import chalk from 'chalk';
import pdf from 'pdf-parse';
import dotenv from 'dotenv';
import OpenAI from 'openai';

import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();

// Fallback: Try reading .env.local from the root directory if key is missing
if (!process.env.OPENAI_API_KEY) {
    dotenv.config({ path: path.resolve(__dirname, '../.env.local') });
}

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors({
    origin: 'http://localhost:3000', // Allow Next.js frontend
    methods: ['POST']
}));
app.use(express.json());

// OpenAI Setup
const openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
});

// Multer – keep uploads in memory
const upload = multer({ storage: multer.memoryStorage() });

// ---------- PDF Text Extractor ----------
async function extractText(buffer) {
    try {
        const data = await pdf(buffer);
        return data.text || "";
    } catch (err) {
        console.error(chalk.red(`❌ pdf-parse failed:`), err.message);
        throw err;
    }
}

// ---------- AI Analyzer ----------
async function analyzeResumeWithAI(text) {
    try {
        const completion = await openai.chat.completions.create({
            messages: [
                {
                    role: "system",
                    content: `You are an expert ATS (Applicant Tracking System) resume analyzer. 
          Analyze the provided resume text and return a JSON object with the following structure:
          {
            "score": number (0-100),
            "keywords": ["array", "of", "relevant", "keywords", "found"],
            "missingKeywords": ["array", "of", "important", "keywords", "missing"],
            "skills": ["array", "of", "skills", "found"],
            "suggestions": ["array", "of", "actionable", "improvement", "suggestions"]
          }
          Be strict but fair. Look for standard sections and keywords.`
                },
                { role: "user", content: `Resume Text:\n${text.slice(0, 10000)}` },
            ],
            model: "gpt-4o-mini",
            response_format: { type: "json_object" },
        });

        const result = JSON.parse(completion.choices[0].message.content);
        return {
            ...result,
            // Ensure fallbacks if AI misses fields
            score: result.score || 0,
            keywords: result.keywords || [],
            missingKeywords: result.missingKeywords || [],
            skills: result.skills || [],
            suggestions: result.suggestions || [],
        };
    } catch (error) {
        console.error("AI Analysis Error:", error);
        // Fallback to basic analysis if AI fails
        return analyzeResumeFallback(text);
    }
}

// ---------- Lightweight Fallback Analyzer ----------
function analyzeResumeFallback(text) {
    console.log(chalk.yellow("⚠️ Using fallback analyzer"));
    let score = 0;
    const keywords = ["developer", "engineer", "react", "node", "python", "java", "sql", "aws"];
    const skills = ["JavaScript", "Python", "C++", "React", "Node.js", "HTML", "CSS"];

    const matchedKeywords = [];
    const matchedSkills = [];

    const lower = text.toLowerCase();

    keywords.forEach((k) => {
        if (lower.includes(k)) {
            matchedKeywords.push(k);
            score += 5;
        }
    });

    skills.forEach((s) => {
        if (lower.includes(s.toLowerCase())) {
            matchedSkills.push(s);
            score += 5;
        }
    });

    const sectionCompleteness = {
        education: lower.includes("education") || lower.includes("university") || lower.includes("college"),
        experience: lower.includes("experience") || lower.includes("employment") || lower.includes("work history"),
        projects: lower.includes("project") || lower.includes("portfolio"),
    };

    if (sectionCompleteness.education) score += 10;
    if (sectionCompleteness.experience) score += 10;
    if (sectionCompleteness.projects) score += 10;

    return {
        score: Math.min(100, score),
        keywords: matchedKeywords,
        skills: matchedSkills,
        missingKeywords: [],
        suggestions: ["Ensure all standard sections are present.", "Add more relevant keywords."],
        sectionCompleteness,
        extractedText: text.slice(0, 2000),
    };
}

// ---------- AI Matcher ----------
async function analyzeMatchWithAI(resumeText, jobDescription) {
    try {
        const completion = await openai.chat.completions.create({
            messages: [
                {
                    role: "system",
                    content: `You are an expert ATS (Applicant Tracking System) and hiring manager. 
          Compare the provided Resume Text against the Job Description.
          Return a JSON object with the following structure:
          {
            "matchScore": number (0-100),
            "matchingKeywords": ["array", "of", "keywords", "present", "in", "both"],
            "missingKeywords": ["array", "of", "important", "keywords", "in", "JD", "but", "missing", "in", "resume"],
            "analysis": "Brief paragraph summarizing the fit.",
            "recommendations": ["array", "of", "specific", "actions", "to", "improve", "match"]
          }
          Be strict. Focus on hard skills, modifications, and experience alignment.`
                },
                {
                    role: "user",
                    content: `JOB DESCRIPTION:\n${jobDescription}\n\nRESUME TEXT:\n${resumeText.slice(0, 10000)}`
                },
            ],
            model: "gpt-4o-mini",
            response_format: { type: "json_object" },
        });

        return JSON.parse(completion.choices[0].message.content);
    } catch (error) {
        console.error("AI Match Error:", error);
        return {
            matchScore: 0,
            matchingKeywords: [],
            missingKeywords: [],
            analysis: "Failed to analyze match due to an error.",
            recommendations: ["Try again later."]
        };
    }
}

// ---------- Upload Endpoint ----------
app.post("/upload", upload.single("file"), async (req, res) => {
    try {
        if (!req.file) {
            console.log(chalk.red("❌ No file uploaded"));
            return res.status(400).json({ error: "No file uploaded" });
        }

        console.log(chalk.green(`📄 Received: ${req.file.originalname}`));
        console.log(chalk.blue(`ℹ️ File mimetype: ${req.file.mimetype}`));
        console.log(chalk.blue(`ℹ️ File size: ${req.file.size} bytes`));

        const text = await extractText(req.file.buffer);
        console.log(chalk.blue(`ℹ️ Extracted text length: ${text.length} chars`));

        const analysis = await analyzeResumeWithAI(text);

        console.log(chalk.green("✅ Analysis complete"));
        return res.json(analysis);
    } catch (err) {
        console.error(chalk.red("❌ Processing error:"), err);
        return res.status(500).json({ error: "Failed to process resume" });
    }
});

// ---------- Match Endpoint ----------
app.post("/match", upload.single("file"), async (req, res) => {
    try {
        if (!req.file || !req.body.jobDescription) {
            return res.status(400).json({ error: "Resume file and Job Description are required" });
        }

        console.log(chalk.magenta(`🎯 Match Request: ${req.file.originalname}`));

        const resumeText = await extractText(req.file.buffer);
        const matchResult = await analyzeMatchWithAI(resumeText, req.body.jobDescription);

        console.log(chalk.green(`✅ Match Score: ${matchResult.matchScore}`));
        return res.json(matchResult);

    } catch (err) {
        console.error(chalk.red("❌ Match error:"), err);
        return res.status(500).json({ error: "Failed to match resume" });
    }
});

app.listen(PORT, () => {
    console.log(chalk.blueBright(`🚀 Server running on http://localhost:${PORT}`));
});
