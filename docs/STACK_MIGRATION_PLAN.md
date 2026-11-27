# AI Learning Platform (LearnSmart) — Master Technology Stack Migration Plan & Architectural Blueprint
**Document Version:** 2.0 (Strict Preservation & Zero-Redesign Edition)
**Project Name:** AI Learning Platform / LearnSmart
**Current Live Production URL:** [https://ai-learning-platform-f13x.onrender.com/](https://ai-learning-platform-f13x.onrender.com/)
**Target Hosting:** Vercel (Deployment Preparation only — no unauthorized production rollout)
**Role:** Senior Full-Stack Software Architect, React.js Specialist, Node.js/Express.js Engineer, MongoDB Specialist, UI Migration Specialist, Vercel Deployment Engineer
**Status:** Awaiting User Approval Before Code Modification

---

## 1. Core Directives & Strict Preservation Mandate

### 1.1 Non-Negotiable Objective
The primary directive of this project is to perform a **technology stack migration** to align with the academic Full-Stack Development syllabus:
- **HTML5**
- **CSS3**
- **Bootstrap 4** (Migrating all Tailwind CSS and Bootstrap 5 CDN fragments to standard Bootstrap 4 + custom CSS)
- **JavaScript**
- **React.js** (Client-side single page application architecture)
- **Node.js & Express.js**
- **MongoDB** (Mongoose ODM)
- **REST APIs**
- **Git & GitHub**
- **Vercel deployment preparation**
- **Existing AI integration** (Google Generative AI / Gemini API)

### 1.2 Strict Invariance Guarantees
1. **Zero Unintentional Redesign**: The UI design, typography, brand colors, spacing, card elevations, micro-animations, hover effects, and responsive breakpoints will be preserved. No arbitrary redesigns or modernizations will be introduced.
2. **Zero Feature Loss**: Every feature verified in the codebase (Landing page, Student Dashboard, Quiz Maker, Quiz Stepper, Quiz Results, AI Resource Generator, Score Progress Analytics, Notes CRUD, To-Do Task Management, Authentication, Admin Student Analytics Dashboard, and Floating AI Chatbot Widget) will be preserved.
3. **Exact Gemini AI Invariance**:
   - The configured model is **`gemini-2.5-flash`** (from `index.js:84`). It will remain strictly configured as `gemini-2.5-flash`.
   - The exact prompt templates, JSON array output formats, cleaning regexes, difficulty mapping switch statements, and automated MongoDB persistence will be preserved verbatim.
4. **URL & Route Contract Preservation**: All existing URLs, HTTP verbs, parameter formats, redirect rules, and authentication guards will remain functional. If new `/api/...` endpoints are introduced for React SPA communication, backward-compatible adapters will be maintained for all existing endpoints (`/quizmaker`, `/submit-quiz`, `/generate-resource`, `/notes`, `/todo`, `/login`, `/signup`, `/logout`, `/user`, `/admin/scores`).
5. **Database & Data Preservation**: The MongoDB schema (`models/profile.js`), collection contents, user IDs, Passport Local password hashes, session records, and subdocuments (`quizzes`, `resources`, `notes`, `todos`, `testScores`) will not be deleted, dropped, reset, or mutated.
6. **Production Safety**:
   - The live Render deployment (`https://ai-learning-platform-f13x.onrender.com/`) will remain operational and untouched.
   - No production environment variables will be altered without explicit consent.
   - No Git commits will be pushed to remote GitHub repositories (`origin/main`) without explicit instruction.
   - The original EJS codebase and server implementation will be preserved for instant rollback.

---

## 2. Comprehensive Inventory of Existing Pages, UI, and Behaviors

### 2.1 Page 1: Landing Page (`views/home.ejs` & root `home.ejs`)
- **Route & Access:** `GET /` (Public).
- **HTML Structure:**
  - Sticky glassmorphic navbar with logo (`LearnSmart`), mobile hamburger toggle (`#mobileMenuBtn`), nav links (`Notes`, `To-Do`, `Dashboard`, `Scores`, `Analysis`, `Login`, `Get Started`, `Logout`).
  - Hero section: Left column with headline (`Unlock Your Full Potential with AI-Powered Learning`), subtext, CTA button (`Start Your Free Assessment` linking to `/quiz` for logged-in students); Right column with Cloudinary image illustration (`WhatsApp_Image_2025-04-05_at_19.32.57_054f2e1a_l45cfx.jpg`).
  - Features section: Section header (`Why Choose LearnSmart?`) + 3 cards in a grid:
    1. *AI-Powered Recommendations* (icon: `fas fa-brain`)
    2. *Intelligent Progress Tracking* (icon: `fas fa-chart-line`)
    3. *Dynamic Resource Generation* (icon: `fas fa-book-open`)
  - CTA Banner: Headline (`Ready to Transform Your Learning?`), subtext, button (`Sign Up For Free` -> `/signup`).
  - Footer: Copyright with dynamic year, tagline (`"Empowering minds, shaping the future."`).
  - Floating Chatbot Widget: Floating container (`.ai-chatbot-container`) at bottom right, iframe modal (`https://sameet-ai-updated.vercel.app/`), toggle circle button (`#aiChatbotToggle`) with pulsing robot icon (`fas fa-robot`).
- **Styling & CSS Tokens:**
  - Font: `'Inter', sans-serif`.
  - CSS Variables: `--primary: #4361ee`, `--primary-light: #e8edff`, `--secondary: #7209b7`, `--dark: #111827`, `--text-primary: #1f2937`, `--text-secondary: #4b5563`, `--bg-light: #f9fafb`, `--border-radius: 12px`.
  - Keyframe animations: `pulse 2s infinite`, `animate-on-scroll` using IntersectionObserver.
- **JavaScript & Interactions:**
  - Navbar scroll elevation on `window.scrollY > 50`.
  - Mobile menu toggle adding `.active` class and switching icon from `fa-bars` to `fa-times`.
  - Chatbot toggle toggling iframe visibility `.active` and switching icon between `fa-robot` and `fa-times`.
  - IntersectionObserver fading in elements with `.animate-on-scroll`.
- **Target React + Bootstrap 4 Preservation:**
  - Component: `Home.jsx` with `Navbar.jsx`, `Footer.jsx`, `ChatbotWidget.jsx`.
  - Bootstrap 4 grid (`container`, `row`, `col-lg-6`, `col-md-4`) combined with the exact CSS tokens from `home.ejs`.

---

### 2.2 Page 2: Student Learning Dashboard (`views/dashboard.ejs`)
- **Route & Access:** `GET /dashboard` (Protected via `req.user`).
- **HTML Structure:**
  - Navbar: Brand logo badge (`LS LearnSmart`), nav links (`Progress`, `Notes`, `To-Do`, `Dashboard`), actions (`New Quiz` -> `/quiz`, `Logout` -> `/logout`).
  - Dashboard Header: Title (`Your Learning Dashboard`), subtitle, and `Refresh Data` button.
  - Overall Stats Grid (4 cards):
    1. *Overall Score* (% correct across all questions in all quizzes, icon `fas fa-check-circle`, color `#4361ee`)
    2. *Topics Covered* (count of unique topics in `user.quizzes`, icon `fas fa-book`, color `#7209b7`)
    3. *Quizzes Completed* (`user.quizzes.length`, icon `fas fa-chart-line`, color `#06d6a0`)
    4. *Best Score* (maximum % score achieved, icon `fas fa-trophy`, color `#ffd166`)
  - Empty State (if `user.quizzes.length === 0`): Icon `fas fa-graduation-cap`, message, CTA button `Take Your First Quiz` -> `/quiz`.
  - Quiz History Grid (reverse chronological order):
    - Card header: Topic title with book icon, `Export Report` button (`exportQuizToPDF(index)`).
    - Quiz metadata pills: Date (`en-US`), total questions count, time, score badge with dynamic gradient (green for >=75%, yellow/orange for 50-74%, purple/pink for <50%).
    - Collapsible Quiz Results: Accordion header (`Quiz Results`), expanding question audit with green/red check/times icons, correct answer, student answer.
    - Collapsible AI Learning Resource: Accordion header (`AI Learning Resource`), status badge (`GENERATED` in green or `PENDING` in yellow), markdown content rendered via Marked.js.
  - Toast notification element (`#toast`).
- **Styling & CSS Tokens:**
  - CSS Variables: `--gradient-primary: linear-gradient(135deg, #667eea 0%, #764ba2 100%)`, `--gradient-secondary: linear-gradient(135deg, #f093fb 0%, #f5576c 100%)`, `--gradient-success: linear-gradient(135deg, #4facfe 0%, #00f2fe 100%)`, `--gradient-bg: linear-gradient(135deg, #f5f7ff 0%, #f0f4ff 100%)`.
  - Card hover transform `translateY(-6px)`, top animated gradient border pseudo-element.
- **JavaScript & Interactions:**
  - `toggleCollapsible(index, type)`: Smooth height transition for question audit and AI resource sections.
  - `exportQuizToPDF(quizIndex)`: Expands all collapsibles, captures card element using `html2canvas` at 2.5 scale, slices across multi-page A4 canvas in `jsPDF`, adds headers/footers (`Page X of Y`, `Generated by LearnSmart Dashboard`), downloads `LearnSmart_Report_<topic>_<date>.pdf`.
  - `refreshData()`: Shows loading spinner toast and refreshes data.
  - `marked.parse()`: Formats AI resource markdown.
- **Target React + Bootstrap 4 Preservation:**
  - Component: `Dashboard.jsx`.
  - Uses Bootstrap 4 cards and grid, maintaining exact styling, `marked`, `html2canvas`, and `jspdf` functionality.

---

### 2.3 Page 3: Quiz Maker / Topic Input (`views/quiz.ejs`)
- **Route & Access:** `GET /quiz` (Protected; verifies student is authenticated and blocks admins).
- **HTML Structure:**
  - Navbar: Consistent LearnSmart navigation.
  - Quizmaker Card (split container):
    - Left Column (Form Section): Title (`Create Your Personalized Quiz`), description, form posting to `/quizmaker` with text input `name="topic"` (`placeholder="e.g., Python, Algebra, History..."`), search icon, submit button (`Generate Quiz` with `fas fa-cogs` icon).
    - Right Column (Info Section): Gradient background with lightbulb watermark icon (`\f0eb`), heading (`Spark Your Curiosity`), motivational text.
- **JavaScript & Interactions:**
  - Form submit handler disables the submit button and replaces text with a CSS spinner + `Generating...` to prevent double-submission.
  - Responsive collapse: Info column hides on screens `<=768px`.
- **Target React + Bootstrap 4 Preservation:**
  - Component: `QuizMaker.jsx`.
  - Form posts to backend `/quizmaker` (or `/api/quiz/generate`) and transitions to Quiz Taking view.

---

### 2.4 Page 4: Interactive Quiz Taking (`views/quizgive.ejs`)
- **Route & Access:** Returned from `POST /quizmaker`.
- **HTML Structure:**
  - Quiz Header: Topic heading, question count pill.
  - Progress Stepper: Row of dots/bars representing question navigation.
  - Form posting to `/submit-quiz`:
    - List of question cards (`#question-block-0`, etc.).
    - For each question: Question header (`Question X of 5`), question prompt, 4 radio option labels (`q0`, `q1`, `q2`, `q3`, `q4`) with letter badges (A, B, C, D) and check icon.
    - Hidden inputs: `answers` (JSON array of correct answers), `questions` (JSON array of question prompts), `topic`.
    - Submit Button: `fas fa-paper-plane Submit Quiz`.
- **Styling:** Custom option cards highlighting with primary border and background on `:checked`.
- **Target React + Bootstrap 4 Preservation:**
  - Component: `QuizTake.jsx`.
  - Maintains exact stepper, option styling, radio selections, and form payload structure.

---

### 2.5 Page 5: Quiz Results (`views/quiz-result.ejs`)
- **Route & Access:** Returned from `POST /submit-quiz`.
- **HTML Structure:**
  - Score Summary Card:
    - Circular doughnut chart canvas (`#scoreChart`) via Chart.js with percentage center text.
    - Headline (`Quiz Complete!`) and summary sentence (`You scored X out of Y on the [Topic] quiz`).
    - Stat Grid (3 cards): Correct Answers (green check), Incorrect Answers (red times), Accuracy percentage (blue bullseye).
  - Detailed Question Audit:
    - Card for each question showing whether student was correct or incorrect.
    - Displays `Your answer: [...]` and `Correct answer: [...]`.
  - Resource CTA Section:
    - Heading (`Ready for the Next Step?`), explanatory text.
    - Form posting to `/generate-resource` with hidden inputs: `topic`, `quizResults` (JSON string of audit results).
    - Button: `fas fa-magic Generate Learning Resources`.
- **JavaScript & Chart.js:**
  - Chart.js doughnut chart rendering with emerald `#06d6a0` (correct) and crimson `#ef476f` (incorrect) arcs, animated on load.
  - Loading spinner state on `generateBtn`.
- **Target React + Bootstrap 4 Preservation:**
  - Component: `QuizResult.jsx`.
  - Integrates Chart.js via `chart.js` / canvas, retaining exact donut styling, audit cards, and resource generation CTA.

---

### 2.6 Page 6: Personalized AI Learning Plan (`views/resource-page.ejs`)
- **Route & Access:** Returned from `POST /generate-resource`.
- **HTML Structure:**
  - Title badge: Topic name in uppercase, optional quiz score percentage pill.
  - Structured Sections parsed from Gemini markdown:
    - *Performance Summary* (icon: `fas fa-chart-pie`)
    - *Common Mistakes and Weak Areas* (icon: `fas fa-exclamation-triangle`)
    - *Recommended Learning Resources* (icon: `fas fa-book-open`)
    - *Practice Problems* (icon: `fas fa-pencil-alt`)
    - *Next Steps* (icon: `fas fa-arrow-right`)
  - Auto-generated Link Cards:
    - Regex detects external URLs, extracts domain (YouTube, GitHub, Medium, Wikipedia), attaches domain-specific icons (`fab fa-youtube`, `fab fa-github`, etc.), and formats as clickable cards opening in new tabs.
- **Target React + Bootstrap 4 Preservation:**
  - Component: `ResourcePage.jsx`.
  - Replicates exact URL card parsing, domain icon detection, and section card layouts.

---

### 2.7 Page 7: Student Progress & Scores (`views/progress.ejs`)
- **Route & Access:** `GET /progress` (Protected via `req.user`).
- **HTML Structure:**
  - Dashboard Header: Title (`Progress Dashboard`), subtitle.
  - Summary Cards: Overall average score, total tests completed, highest score.
  - Chart Cards:
    - Performance Over Time: Line chart showing test scores across attempts.
    - Topic Comparison: Bar chart comparing performance across topics.
  - Topic Score Table: Listing all attempts per topic.
- **JavaScript & Chart.js:**
  - Multi-series line and bar charts using Chart.js.
- **Target React + Bootstrap 4 Preservation:**
  - Component: `Progress.jsx`.
  - Retains all score calculations, Chart.js line and bar configurations, and topic histories.

---

### 2.8 Page 8 & 9: Notes & Edit Note (`views/notes.ejs` & `views/editNote.ejs`)
- **Existing Implementation Detail:**
  - Currently loads Tailwind CSS CDN (`tailwindcss@2.2.19`).
  - `notes.ejs`: Container with title `📝 Your Notes`, form posting to `/notes` (`title`, `content`, button `➕ Add Note`), list of notes with `✏️ Edit` link (`/notes/edit/:index`) and `🗑️ Delete` button (`POST /notes/delete/:index`).
  - `editNote.ejs`: Container with title `✏️ Edit Note`, form posting to `/notes/edit/:index` with populated `title` and `content`, button `💾 Save Changes`, link `← Back to Notes`.
- **Bootstrap 4 Migration Specification (Strict 1:1 Visual Mapping):**
  - Replace Tailwind container (`max-w-3xl mx-auto mt-10 p-6 bg-white rounded shadow`) with Bootstrap 4: `container`, `card shadow-sm border-0`, `p-4 my-4`.
  - Replace Tailwind form classes (`border p-2 w-full rounded focus:ring-2 focus:ring-indigo-400`) with Bootstrap 4: `form-group`, `form-control`.
  - Replace Tailwind buttons (`bg-indigo-600 text-white px-4 py-2 rounded hover:bg-indigo-700`) with Bootstrap 4 + brand CSS: `btn btn-primary` styled with `#4361ee`.
  - Replicate exact margins, paddings, fonts, and responsiveness without Tailwind CDN.
- **Target React + Bootstrap 4 Preservation:**
  - Components: `Notes.jsx` and `EditNote.jsx`.

---

### 2.9 Page 10: To-Do Task Management (`views/todos.ejs`)
- **Existing Implementation Detail:**
  - Currently loads Tailwind CSS CDN (`tailwindcss@2.2.19`) alongside custom CSS.
  - Title `📝 Your To-Do List`.
  - Add Task Form: GET request to `/todo/add?task=...` with text input and `+ Add` button.
  - Task List: Displays tasks with strikethrough styling for completed tasks, green check button (`/todo/complete?index=...`), and red trash button (`/todo/delete?index=...`).
  - Back to Dashboard link.
- **Bootstrap 4 Migration Specification:**
  - Replace Tailwind utilities with Bootstrap 4 list group / card components (`list-group`, `list-group-item d-flex justify-content-between align-items-center`, `btn btn-sm`).
  - Preserve exact layout, borders, font weights, and strikethrough behaviors.
- **Target React + Bootstrap 4 Preservation:**
  - Component: `Todos.jsx`.
  - Preserves exact endpoints `/todo/add`, `/todo/complete`, `/todo/delete` and React state synchronization.

---

### 2.10 Page 11 & 12: Authentication (`views/users/login.ejs` & `views/users/signup.ejs`)
- **Existing Implementation Detail:**
  - Currently loads Bootstrap 5.3 CDN.
  - Two-column split card:
    - Left Column (Illustration): Linear gradient background (`#4f46e5` to `#4338ca`), headline, Freepik illustration image, link to toggle between Login and Signup. (Hidden on mobile `<992px`).
    - Right Column (Form):
      - `login.ejs`: Post to `/login`, fields `username` (or email), `password` (with eye toggle visibility button), `rememberMe` checkbox, `Forgot password?` link, submit button `Login`, footer link to signup.
      - `signup.ejs`: Post to `/signup`, fields `username`, `email`, `password` (with real-time password strength bar and eye toggle), `educationLevel` select dropdown (grouped by `School` and `College/University`), `termsCheck` checkbox, submit button `Create Account`.
- **Bootstrap 4 Migration Specification:**
  - Replace Bootstrap 5-specific syntax (e.g. `me-2` -> `mr-2`, `ms-2` -> `ml-2`, `data-bs-toggle` -> `data-toggle`).
  - Standardize on Bootstrap 4.6.2 grid and input groups (`input-group-prepend`, `input-group-text`).
  - Preserve identical card dimensions (max-width 1200px), border radiuses (20px), illustrations, input styling, and validation behaviors.
- **Target React + Bootstrap 4 Preservation:**
  - Components: `Login.jsx` and `Signup.jsx`.

---

### 2.11 Page 13 & 14: Admin Analytics & Scores (`views/admin/scores.ejs` & `views/admin/dashboard.ejs`)
- **Route & Access:** `GET /admin/scores` (Protected: requires admin credentials; regular users redirected or blocked).
- **HTML Structure:**
  - Header: Admin navigation, brand logo, Logout action.
  - Filter Controls:
    - Dropdown filters for `Topic` and `Student` username.
    - Submit filter action.
  - Analytics Summary Cards: Total students, total attempts, average performance.
  - Scores Table: Username, education level, topic, individual score array, average score percentage.
  - Chart Visualizations: Comparison bar/line charts of student scores across subjects.
- **Target React + Bootstrap 4 Preservation:**
  - Component: `AdminScores.jsx`.
  - Full filter state management, score aggregation, and table rendering matching the existing server logic.

---

## 3. Strict Gemini AI Invariance Specification

The AI subsystem in `index.js` will be preserved without modification to prompts, model selection, or parsing logic.

### 3.1 Model Configuration (Verbatim Preservation)
```javascript
// Existing configuration in index.js:84
const { GoogleGenerativeAI } = require("@google/generative-ai");
const genAI = new GoogleGenerativeAI(apiKey);

// STRICT REQUIREMENT: Preserved exactly as gemini-2.5-flash
const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });
```

### 3.2 Quiz Generator Logic (`/quizmaker`)
1. **Difficulty Selection Logic:**
```javascript
switch (educationLevel) {
  case "Primary (Classes 1-5)":
    difficulty = "beginner";
    break;
  case "Middle (Classes 6-8)":
    difficulty = "easy";
    break;
  case "Secondary (Classes 9-10)":
    difficulty = "intermediate";
    break;
  case "Higher Secondary (Classes 11-12)":
    difficulty = "advanced";
    break;
  case "1st Year":
  case "2nd Year":
    difficulty = "college-basic";
    break;
  case "3rd Year":
  case "4th Year":
    difficulty = "college-advanced";
    break;
  default:
    difficulty = "general";
    break;
}
```
2. **Exact Quiz Prompt:**
```
Create a 5-question multiple choice quiz on the topic "${topic}"
appropriate for ${educationLevel} (${difficulty} difficulty level).

Requirements:
- Questions should match the education level
- Format as a valid JSON array
- Include 4 options per question
- Mark the correct answer

Example format:
[
  {
    "question": "Question text?",
    "options": ["option1", "option2", "option3", "option4"],
    "answer": "correct option",
    "explanation": "Brief explanation of the answer"
  },
  ...
]

Important: Only output the JSON array, no additional text or markdown.
```
3. **Response Cleaning & JSON Parsing:**
```javascript
if (typeof quizRaw === "string") {
  quizRaw = quizRaw.trim();
  quizRaw = quizRaw.replace(/```(json)?/g, "");
}
const quiz = JSON.parse(quizRaw);
```

### 3.3 Resource Generator Logic (`/generate-resource`)
1. **Exact Prompt:**
Preserve the exact multi-section markdown prompt with headings:
- `✨ **Performance Summary** ✨`
- `🎯 **Common Mistakes and Weak Areas** 🎯`
- `📚 **Recommended Learning Resources** 📚`
- `🧠 **Practice Problems** 🧠`
- `🚀 **Next Steps** 🚀`
2. **Persistence Execution:**
```javascript
if (req.user) {
  const user = await User.findById(req.user._id);
  user.quizzes.push({ topic, results: quizResults });
  user.resources.push({ topic, content: resource });

  const score = quizResults.filter((q) => q.isCorrect).length;
  if (!user.testScores) user.testScores = [];

  let topicScoreEntry = user.testScores.find((ts) => ts.topic === topic);
  if (topicScoreEntry) {
    topicScoreEntry.scores.push(score);
  } else {
    user.testScores.push({ topic, scores: [score] });
  }
  await user.save();
}
```

---

## 4. Route & URL Contract Preservation (With Backward Compatibility)

To ensure that neither existing external links, bookmarks, forms, nor new React client routes fail, the Express backend will support **both** form-encoded/browser-rendered requests and JSON API requests:

| Route | Method | Original Request / Body | Original Behavior | Migrated Support Strategy |
| :--- | :--- | :--- | :--- | :--- |
| `/` | `GET` | None | Renders `home.ejs` | React SPA handles client-side; server serves React `index.html` |
| `/quiz` | `GET` | Session cookie | Renders `quiz.ejs` (checks auth, blocks admin) | React route `/quiz`; backend API `/api/quiz` checks session |
| `/quizmaker` | `POST` | `topic` | Renders `quizgive.ejs` | Backend supports existing `POST /quizmaker` (returns JSON or HTML based on `Accept` header) and `/api/quiz/generate` |
| `/submit-quiz` | `POST` | `q0..q4`, `answers`, `questions`, `topic` | Renders `quiz-result.ejs` | Backend supports existing `POST /submit-quiz` and `/api/quiz/submit` |
| `/generate-resource` | `POST` | `topic`, `quizResults` | Saves to DB, renders `resource-page.ejs` | Backend supports existing `POST /generate-resource` and `/api/quiz/resource` |
| `/dashboard` | `GET` | Session cookie | Renders `dashboard.ejs` with `user` | React route `/dashboard`; backend `/api/dashboard` returns `{ user, stats }` |
| `/progress` | `GET` | Session cookie | Renders `progress.ejs` with `testScores` | React route `/progress`; backend `/api/progress` returns `{ testScores, user }` |
| `/user` | `GET` | Session cookie | Returns JSON `{ id, email, username, educationLevel }` | **Retained 100% verbatim** as `/user` and aliased to `/api/user` |
| `/signup` | `GET` | None | Renders `views/users/signup.ejs` | React route `/signup` |
| `/signup` | `POST` | `username`, `email`, `password`, `educationLevel` | Registers user with passport, redirects to `/login` | Supports both form redirect and JSON `{ success: true, user }` |
| `/login` | `GET` | None | Renders `views/users/login.ejs` | React route `/login` |
| `/login` | `POST` | `username`, `password` | Passport auth; redirects admin to `/admin/scores`, user to `/` | Supports both form redirect and JSON `{ success: true, user, redirectUrl }` |
| `/logout` | `GET` | Session cookie | Calls `req.logout()`, redirects to `/login` | Supports both redirect and JSON `{ success: true }` |
| `/notes` | `GET` | Session cookie | Renders `notes.ejs` with `user` | React route `/notes`; backend `/api/notes` returns `{ notes }` |
| `/notes` | `POST` | `title`, `content` | Pushes note, redirects to `/notes` | Supports both form redirect and JSON `{ success: true, note }` |
| `/notes/edit/:index` | `GET` | Param `:index` | Renders `editNote.ejs` | React route `/notes/edit/:index` |
| `/notes/edit/:index` | `POST` | `title`, `content` | Updates note, redirects to `/notes` | Supports both form redirect and JSON `{ success: true }` |
| `/notes/delete/:index` | `POST` | Param `:index` | Splices note, redirects to `/notes` | Supports both form redirect and JSON `{ success: true }` |
| `/todo` | `GET` | Session cookie | Renders `todos.ejs` with `todos` | React route `/todo`; backend `/api/todos` returns `{ todos }` |
| `/todo/add` | `GET` | Query `task` | Pushes `{ task }`, redirects to `/todo` | Supports both query redirect and JSON `{ success: true }` |
| `/todo/complete` | `GET` | Query `index` | Sets `completed: true`, redirects to `/todo` | Supports both query redirect and JSON `{ success: true }` |
| `/todo/delete` | `GET` | Query `index` | Splices todo, redirects to `/todo` | Supports both query redirect and JSON `{ success: true }` |
| `/admin/scores` | `GET` | Query `topic`, `student` | Renders `admin/scores.ejs` | React route `/admin/scores`; backend `/api/admin/scores` returns `{ scores, uniqueTopics, uniqueStudents }` |

---

## 5. MongoDB Database & Persistence Preservation

1. **Schema Identity**: `models/profile.js` will remain completely unchanged.
2. **Passport Local Hashes**: The `passport-local-mongoose` schema plugin handles salt and hash calculations. No change in hashing algorithm will occur.
3. **Session Store (`connect-mongo`)**:
   - In production and serverless, sessions are stored in MongoDB Atlas via `connect-mongo`.
   - The cookie will be configured with:
     ```javascript
     cookie: {
       maxAge: 7 * 24 * 60 * 60 * 1000,
       httpOnly: true,
       secure: process.env.NODE_ENV === "production",
       sameSite: process.env.NODE_ENV === "production" ? "none" : "lax"
     }
     ```
4. **Serverless Connection Reuse Pattern**:
   To prevent exhausting MongoDB connection limits on Vercel:
   ```javascript
   let cachedDb = null;
   async function connectToDatabase() {
     if (cachedDb && mongoose.connection.readyState === 1) {
       return cachedDb;
     }
     cachedDb = await mongoose.connect(process.env.ATLAS_URL || process.env.MONGODB_URI);
     return cachedDb;
   }
   ```
5. **Zero Data Destruction**: No drop operations, collections resets, or seeding scripts will be executed.

---

## 6. Comprehensive Compatibility Risks & Technical Mitigations

| Risk ID | Identified Compatibility Risk | Potential Failure Mode | Technical Mitigation Strategy |
| :---: | :--- | :--- | :--- |
| **R1** | **Tailwind to Bootstrap 4 Visual Disparity** | Form fields, note cards, and todo items might look generic or misaligned when Tailwind utility classes are removed. | Manually inventory every Tailwind class used in `notes.ejs`, `editNote.ejs`, and `todos.ejs`. Use Bootstrap 4 grid and cards alongside custom CSS tokens (`#4f46e5`, `#10b981`, `#e5e7eb`, border radiuses, shadows) to guarantee pixel-for-pixel visual equivalence. |
| **R2** | **Bootstrap 5 to Bootstrap 4 Syntax Drift** | Attribute mismatches (`data-bs-toggle` vs `data-toggle`, `me-2` vs `mr-2`) could break dropdowns, password toggles, or spacing in login/signup. | Refactor all modal/dropdown triggers and form markup strictly to Bootstrap 4.6.2 standards (`data-toggle="dropdown"`, `mr-2`, `input-group-prepend`). Verify in browser. |
| **R3** | **Serverless Express Session State** | On Vercel, serverless function invocations are stateless. If session cookies are misconfigured, authentication state will be lost across requests. | Maintain `connect-mongo` session persistence backed by MongoDB Atlas. Configure session cookies with `sameSite: 'lax'` (or `'none'` with `secure: true` when cross-origin) and enable `credentials: 'include'` on all client Axios/fetch calls. |
| **R4** | **Gemini AI Call Latency on Vercel** | AI quiz generation or study plan creation might exceed the default 10-second serverless execution limit on Vercel Hobby tier. | In `vercel.json`, configure `maxDuration: 30` (or `60`) for `api/index.js`. Provide client-side loading spinners and timeouts to give feedback to the user. |
| **R5** | **Client-Side Routing 404s on Vercel** | Direct navigation to `/dashboard` or `/quiz` on Vercel will return 404 if the server tries to look for a physical file instead of falling back to React's `index.html`. | Configure explicit rewrite rules in `vercel.json`: route `/api/(.*)` to the serverless function and route all other paths `/(.*)` to `/index.html`. |
| **R6** | **CORS & Cookie Rejection in Local Dev** | If React runs on Vite (`localhost:5173`) and Express runs on `localhost:5000`, browser security could block session cookies. | Configure Vite proxy in `client/vite.config.js` to route all `/api` requests through Vite's local dev server (`localhost:5173/api` -> `localhost:5000/api`), maintaining a seamless single-origin environment in development. |
| **R7** | **Third-Party Script Dependency (PDF & Charts)** | `jspdf`, `html2canvas`, and `Chart.js` loaded via CDN in EJS could fail if bundled incorrectly in React. | Install the verified npm packages (`chart.js@^4.4.4`, `html2canvas@^1.4.1`, `jspdf@^2.5.1`, `marked@^14.0.0`) in `client/package.json` and wrap canvas/DOM references with React `useRef` hooks to ensure exact rendering. |
| **R8** | **Iframe Embedding Policy for Chatbot** | The Sameet AI chatbot iframe (`https://sameet-ai-updated.vercel.app/`) could be blocked if CSP or iframe sandbox attributes are missing. | Preserve the exact iframe attributes: `src="https://sameet-ai-updated.vercel.app/"`, `title="AI Chatbot"`, `allow="microphone"`. |

---

## 7. Page-by-Page and Workflow-by-Workflow Regression Checklist

The migrated application will be subjected to the following verification matrix before declaring Phase 1 complete:

| Workflow / Page | Desktop Viewport (1440px) | Tablet Viewport (768px - 992px) | Mobile Viewport (375px - 480px) | Functional Contract Verified | Status |
| :--- | :---: | :---: | :---: | :--- | :---: |
| **1. Landing Page** | Check hero, 3 feature cards, CTA, footer | Check card stacking, nav toggle | Check mobile hamburger, button full width | Scroll elevation, chatbot popup toggle | `NOT RUN` |
| **2. Login Workflow** | 2-column card, illustration left, form right | Illustration hides, form centered | Full width padding, touch inputs | Password visibility toggle, Passport auth, admin vs user redirect | `NOT RUN` |
| **3. Signup Workflow** | 2-column card, education level dropdown | Illustration hides, form centered | Full width padding | Strength indicator bar, unique email/username checks | `NOT RUN` |
| **4. Quiz Maker** | Split card with lightbulb watermark | Watermark info hides | Full width form | Topic input, loading state spinner, AI generation | `NOT RUN` |
| **5. Quiz Taking** | Stepper progress bar, 4 options per card | Stepper adapts | Options wrap cleanly | Stepper navigation, radio selection, payload compilation | `NOT RUN` |
| **6. Quiz Results** | Donut chart, accuracy pills, question audit | Donut scales | Stacked cards | Chart.js doughnut animation, score calculation, resource CTA | `NOT RUN` |
| **7. AI Resource Page** | Domain cards, icon badges, practice math | Grid scales | Single column link cards | Markdown parsing, YouTube/web links open new tabs | `NOT RUN` |
| **8. Dashboard** | 4 stats cards, reverse quiz list, PDF button | 2x2 stats grid | 1x4 stats grid | Collapsible questions/AI resource, PDF export download | `NOT RUN` |
| **9. Progress Page** | Multi-series line & bar charts, score table | Charts scale | Scrollable table | Score calculations, chart tooltip rendering | `NOT RUN` |
| **10. Notes Module** | Form top, list below, edit/delete actions | Responsive form | Full width textareas | Add note, edit note, delete note, empty state | `NOT RUN` |
| **11. To-Do Module** | Card container, add input + button, list | Card scales | Form stacks input/button | Add task, complete strikethrough, delete task | `NOT RUN` |
| **12. Admin Scores** | Filter row, metric cards, score table | Table horizontally scrolls | Stacked filters | Topic & student dropdown filters, score averages | `NOT RUN` |
| **13. AI Chatbot Widget** | Floating bottom-right icon, modal iframe | Modal scales | Modal fills screen (width calc(100vw-40px)) | Pulse animation, open/close toggle | `NOT RUN` |

*Note: All statuses remain `NOT RUN` until the migration is executed and verified in Phase 10.*

---

## 8. Rollback and Safety Strategy

1. **Pre-Migration Git Checkpoint**: A dedicated local Git tag `pre-migration-baseline` will be recorded so that running `git reset --hard pre-migration-baseline` restores the pristine EJS state instantly.
2. **Untouched Render Service**: The active Render service and database will not be notified of or linked to any unapproved code.
3. **Legacy Files Retained**: `views/`, `public/`, and legacy `home.ejs` will remain untouched in the codebase throughout Phase 1 so that switching entrypoints is always possible.

---

## 9. Next Steps Requiring User Approval

Per your explicit instructions:
- **No application code has been modified yet.**
- **No database records or credentials have been touched.**
- **No Git commits or pushes have been executed.**

**I am now paused and waiting for your review and approval of this revised plan.** Once approved, we will proceed to execute the migration in strict accordance with this plan.
