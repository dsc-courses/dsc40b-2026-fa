// Study mode on the practice-set pages (practice/quiz-01.html, ...).
//
// A "Browse | Study" pair of tabs goes above the hardest-problems switch.
// Browse is the page as practicebank writes it. Study hides the list and asks
// one problem at a time: the problem's own element is moved from the list into
// a card (and back when the student moves on), with its solutions hidden.
//
// - Multiple-choice and select-all parts are checked against the correct
//   choices, which practicebank marks with data-correct (0.1.16 and later). A
//   problem whose parts are all like that is graded automatically; any other
//   is graded by the student: show the solution, then Got it / Partly /
//   Missed it.
// - The next problem is chosen from the student's record, kept in this
//   browser's localStorage (and nowhere else), by skill: a missed problem
//   comes back a few problems later; otherwise the weakest skill, preferring
//   problems not seen yet, and 🌶️ problems only once a skill is going well.
//   The hardest-problems switch limits study to 🌶️ problems, as it limits the
//   list.
// - Skills come from problems.json: each problem's main_skills and
//   supporting_skills, and (added by problems/practice/problems_json.py) each
//   skill's description, group and lecture, and the released lectures' slides.
//
// Without JavaScript, or if problems.json can't be loaded, the page is left as
// it is.

(function () {
    "use strict";

    const STORE = "dsc40b-study";
    const MODE = "dsc40b-study-mode";
    const GRADE_VALUE = { got: 1, part: 0.5, miss: 0 };
    // how many problems later a problem comes back after a miss, or a partly
    const AGAIN = { miss: 3, part: 6 };

    function load(key, fallback) {
        try {
            const v = localStorage.getItem(key);
            return v ? JSON.parse(v) : fallback;
        } catch (e) {
            return fallback;
        }
    }
    function save(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
    }

    function freshRecord() { return { turn: 0, skills: {}, problems: {} }; }

    function start() {
        const set = document.querySelector(".prose:has(> .practicebank-problems)");
        const list = set && set.querySelector(":scope > .practicebank-problems");
        if (!list) { return; }
        // practice sets only (practice/<set>.html), not the per-tag pages
        const page = location.pathname.split("/").pop().replace(/\.html$/, "");
        if (location.pathname.includes("/tags/")) { return; }

        fetch("problems.json")
            .then(r => r.ok ? r.json() : Promise.reject(r.status))
            .then(index => {
                if (!index.tagsets || !index.tagsets.some(t => t.identifier === page)) { return; }
                setUp(set, list, index);
            })
            .catch(() => {});
    }

    function setUp(set, list, index) {
        const info = {};
        for (const p of index.problems) { info[p.number] = p; }
        const skills = index.skills || {};
        const slides = {};
        for (const l of index.lectures || []) { slides[l.number] = l.slides; }

        // the problems on the page, by number
        const problems = [];
        for (const el of list.querySelectorAll(":scope > .problem-outer")) {
            const m = (el.querySelector("h2") || {}).textContent?.match(/Problem #(\w+)/);
            if (!m) { continue; }
            const p = info[m[1]] || {};
            problems.push({
                n: m[1],
                el: el,
                main: p.main_skills || [],
                supporting: p.supporting_skills || [],
                hard: (el.dataset.badges || "").split(" ").includes("hard"),
            });
        }
        if (!problems.length) { return; }
        const byNumber = {};
        for (const p of problems) { byNumber[p.n] = p; }

        // the skills the page's problems test, in skills.yaml's order, by group
        const used = new Set(problems.flatMap(p => p.main));
        const groups = [];
        for (const [id, s] of Object.entries(skills)) {
            if (!used.has(id)) { continue; }
            let g = groups.find(g => g.name === s.group);
            if (!g) { g = { name: s.group, skills: [] }; groups.push(g); }
            g.skills.push(id);
        }

        let record = load(STORE, freshRecord());
        let current = null;     // the problem being asked
        let placeholder = null; // where its element goes back to in the list
        let why = "";
        let focus = null;       // a skill the student asked to practice

        // ---- the page's own parts: the tabs, and the study section --------------

        const filter = set.querySelector(":scope > .practicebank-filter");
        const tabs = document.createElement("div");
        tabs.className = "study-tabs";
        tabs.setAttribute("role", "tablist");
        tabs.innerHTML =
            '<button type="button" role="tab" data-mode="browse">Browse</button>' +
            '<button type="button" role="tab" data-mode="study">Study</button>';
        (filter || list).before(tabs);

        const study = document.createElement("section");
        study.className = "study";
        study.hidden = true;
        study.innerHTML = `
            <div class="study-head">
                <span class="study-tally">
                    <span><i class="study-dot" style="background:var(--s-green)"></i><b data-tally="got">0</b> got</span>
                    <span><i class="study-dot" style="background:var(--s-amber)"></i><b data-tally="part">0</b> partly</span>
                    <span><i class="study-dot" style="background:var(--s-red)"></i><b data-tally="miss">0</b> missed</span>
                </span>
                <span class="study-spacer"></span>
                <button type="button" class="study-ghost" data-act="skills" aria-expanded="false">Your skills</button>
            </div>
            <div class="study-skills" hidden>
                <h3>Your skills</h3>
                <p class="study-hint">From your answers in this browser. Open a topic to see its skills, with their lectures; "Practice" asks only problems on that skill.</p>
                <div data-part="topics"></div>
            </div>
            <p class="study-why" data-part="why"></p>
            <div class="study-card" data-part="card"></div>
            <p class="study-foot">Your progress is saved in this browser only; nothing is sent anywhere.
                <button type="button" data-act="forget">Forget my progress</button></p>`;
        list.before(study);

        const $ = sel => study.querySelector(sel);
        const card = $('[data-part="card"]');

        // ---- the record --------------------------------------------------------

        function score(id) {
            const s = record.skills[id];
            return s ? s.score : null;
        }
        function grade(g) {
            const value = GRADE_VALUE[g];
            record.turn++;
            const p = current;
            record.problems[p.n] = {
                last: record.turn,
                grade: g,
                again: g === "got" ? null : record.turn + AGAIN[g],
            };
            for (const id of p.main) { blend(id, value, 0.5); }
            for (const id of p.supporting) { blend(id, value, 0.2); }
            save(STORE, record);
            renderTally();
            renderSkills();
        }
        function blend(id, value, weight) {
            const s = record.skills[id];
            if (!s) { record.skills[id] = { score: value, n: 1 }; return; }
            s.score = (1 - weight) * s.score + weight * value;
            s.n++;
        }

        // ---- choosing the next problem ------------------------------------------

        function hardOnly() {
            const b = filter && filter.querySelector('button[data-only="hard"]');
            return !!b && b.getAttribute("aria-checked") === "true";
        }

        function skillName(id) {
            const s = skills[id];
            return s ? s.group : id;
        }

        function pick() {
            let pool = problems.filter(p => !hardOnly() || p.hard);
            if (focus) {
                const f = pool.filter(p => p.main.includes(focus));
                if (f.length) { pool = f; } else { focus = null; }
            }
            if (!pool.length) { show(null); return; }

            const turn = record.turn;
            const recent = p => record.problems[p.n] && record.problems[p.n].last > turn - 4;
            let candidates = pool.filter(p => p !== current && !recent(p));
            if (!candidates.length) { candidates = pool.filter(p => p !== current); }
            if (!candidates.length) { candidates = pool; }

            // a missed (or partly) problem whose time has come comes back first
            const due = candidates
                .filter(p => record.problems[p.n] && record.problems[p.n].again !== null &&
                             record.problems[p.n].again <= turn)
                .sort((a, b) => record.problems[a.n].again - record.problems[b.n].again);
            if (due.length && !focus) {
                const p = due[0];
                const ago = turn - record.problems[p.n].last;
                why = `Back again: you ${record.problems[p.n].grade === "miss" ? "missed" : "partly got"} this ${ago} problem${ago === 1 ? "" : "s"} ago.`;
                return show(p);
            }

            // otherwise, by how much the problem's skills need practice
            const need = p => {
                const scores = p.main.map(score);
                const known = scores.filter(s => s !== null);
                // a skill not seen yet counts as needing practice
                const s = known.length ? Math.min(...scores.map(s => s === null ? 0.45 : s)) : 0.45;
                let v = 1 - s;
                const r = record.problems[p.n];
                if (!r) { v += 0.25; }                 // not seen yet
                else if (r.grade === "got") { v -= 0.5; }
                if (p.hard && !hardOnly() && s < 0.6) { v -= 0.3; } // 🌶️ once it's going well
                return v + Math.random() * 0.15;       // so the same history doesn't always pick the same problem
            };
            candidates.sort((a, b) => need(b) - need(a));
            const p = candidates[0];
            const id = p.main[0];
            const s = id ? score(id) : null;
            const name = id ? skillName(id) : "this set";
            // the topic (the skill's group) names it; the skills panel has the
            // skill's full description
            why = focus ? `Practicing a skill in ${name}, as you asked.`
                : !Object.keys(record.problems).length ? `Starting with ${name}.`
                : s === null ? `A new skill in ${name}.`
                : s < 0.5 ? `A skill in ${name} you missed a problem on.`
                : s < 0.75 ? `A skill in ${name} that's getting there.`
                : `A skill in ${name} you know, to keep it fresh.`;
            if (hardOnly()) { why = "🌶️ only. " + why; }
            show(p);
        }

        // ---- the card --------------------------------------------------------------

        function putBack() {
            if (current && placeholder) {
                placeholder.replaceWith(current.el);
                placeholder = null;
            }
        }

        function show(p) {
            putBack();
            current = p;
            const whyEl = $('[data-part="why"]');
            if (!p) {
                card.className = "study-card";
                card.innerHTML = '<p class="study-empty">No problems here match. Turn off the hardest-problems switch to see them all.</p>';
                whyEl.hidden = true;
                return;
            }
            whyEl.hidden = false;
            whyEl.textContent = "↻ " + why + " ";
            if (focus) {
                const stop = document.createElement("button");
                stop.type = "button";
                stop.textContent = "Stop";
                stop.addEventListener("click", () => { focus = null; pick(); });
                whyEl.append(stop);
            }

            placeholder = document.createComment("study");
            p.el.replaceWith(placeholder);
            card.innerHTML = "";
            card.className = "study-card study-unrevealed";
            // inside a .practicebank-problems of its own, so the site's styles
            // for a problem in the list (its title and tags, its solutions) apply
            const holder = document.createElement("div");
            holder.className = "practicebank-problems study-problem";
            holder.append(p.el);
            card.append(holder);
            p.el.querySelectorAll("details").forEach(d => { d.open = true; });
            p.el.querySelectorAll(".choice").forEach(c => c.classList.remove("study-right", "study-wrong"));
            p.el.querySelectorAll("input.choice").forEach(i => { i.checked = false; i.disabled = false; });

            const auto = autoGradable(p);
            const actions = document.createElement("div");
            actions.className = "study-actions";
            if (auto) {
                actions.innerHTML =
                    '<button type="button" class="study-btn study-primary" data-act="check">Check answer</button>' +
                    '<button type="button" class="study-skip" data-act="skip">Skip</button>';
            } else {
                const prompt = document.createElement("p");
                prompt.className = "study-prompt";
                prompt.textContent = "Work it out, then check the solution.";
                card.append(prompt);
                actions.innerHTML =
                    '<button type="button" class="study-btn study-primary" data-act="reveal">Show solution</button>' +
                    '<button type="button" class="study-skip" data-act="skip">Skip</button>';
            }
            card.append(actions);
        }

        // the parts of a problem: its subproblems, or the problem itself
        function parts(p) {
            const subs = p.el.querySelectorAll(".subproblem");
            return subs.length ? [...subs] : [p.el];
        }
        function choiceGroups(scope) {
            return [...scope.querySelectorAll(".multiple-choices, .multiple-select")]
                .filter(g => g.querySelector(".choice[data-correct]"));
        }
        function autoGradable(p) {
            return parts(p).every(part => choiceGroups(part).length > 0);
        }

        // marks the choices; returns the fraction of choice groups answered right
        function markChoices(p) {
            const groups = choiceGroups(p.el);
            let right = 0;
            for (const g of groups) {
                let ok = true;
                for (const c of g.querySelectorAll(".choice")) {
                    const input = c.querySelector("input");
                    const correct = c.hasAttribute("data-correct");
                    if (correct) { c.classList.add("study-right"); }
                    if (input && input.checked && !correct) { c.classList.add("study-wrong"); }
                    if (input && input.checked !== correct) { ok = false; }
                    if (input) { input.disabled = true; }
                }
                if (ok) { right++; }
            }
            return groups.length ? right / groups.length : null;
        }

        function reveal() {
            card.classList.remove("study-unrevealed");
            card.querySelector(".study-prompt")?.remove();
        }

        function next() {
            pick();
            card.scrollIntoView({ block: "nearest", behavior: "smooth" });
            const top = $('[data-part="why"]').getBoundingClientRect().top;
            if (top < 0) { window.scrollBy({ top: top - 16, behavior: "smooth" }); }
        }

        card.addEventListener("click", event => {
            const b = event.target.closest("button[data-act]");
            if (!b) { return; }
            const act = b.dataset.act;
            if (act === "skip") { next(); return; }
            if (act === "check") {
                const fraction = markChoices(current);
                const g = fraction === 1 ? "got" : fraction > 0 ? "part" : "miss";
                grade(g);
                reveal();
                const actions = card.querySelector(".study-actions");
                actions.innerHTML = '<button type="button" class="study-btn study-primary" data-act="next">Next problem →</button>';
                const verdict = document.createElement("p");
                verdict.className = "study-verdict " + (g === "got" ? "study-ok" : "study-no");
                verdict.textContent = g === "got" ? "Correct!" : g === "part" ? "Partly right." : "Not quite.";
                actions.before(verdict);
                return;
            }
            if (act === "reveal") {
                markChoices(current);
                reveal();
                const actions = card.querySelector(".study-actions");
                actions.outerHTML = `
                    <div class="study-grade"><p>How did you do?</p>
                    <div class="study-actions">
                        <button type="button" class="study-btn study-got" data-act="got">Got it</button>
                        <button type="button" class="study-btn study-part" data-act="part">Partly</button>
                        <button type="button" class="study-btn study-miss" data-act="miss">Missed it</button>
                    </div></div>`;
                return;
            }
            if (act === "got" || act === "part" || act === "miss") { grade(act); next(); return; }
            if (act === "next") { next(); }
        });

        // ---- the tally and the skills panel ------------------------------------------

        function renderTally() {
            const counts = { got: 0, part: 0, miss: 0 };
            for (const p of problems) {
                const r = record.problems[p.n];
                if (r) { counts[r.grade]++; }
            }
            for (const k in counts) { $(`[data-tally="${k}"]`).textContent = counts[k]; }
        }

        function status(s) {
            if (s === null) { return ["Not started", "var(--s-faint)", 0]; }
            if (s < 0.45) { return ["Review", "var(--s-red)", s]; }
            if (s < 0.75) { return ["Getting there", "var(--s-amber)", s]; }
            return ["Strong", "var(--s-green)", s];
        }
        function bar(s) {
            const [, color, w] = status(s);
            return `<span class="study-bar"><i style="width:${Math.max(w, 0.04) * 100}%;background:${color}"></i></span>`;
        }
        function escape(text) {
            const d = document.createElement("span");
            d.textContent = text;
            return d.innerHTML;
        }

        function renderSkills() {
            const holder = $('[data-part="topics"]');
            const open = new Set([...holder.querySelectorAll(".study-topic[open]")].map(d => d.dataset.group));
            holder.innerHTML = groups.map(g => {
                const seen = g.skills.map(score).filter(s => s !== null);
                // the skills tried so far; a topic is "Not started" until one is
                const avg = seen.length ? seen.reduce((a, b) => a + b, 0) / seen.length : null;
                const [label, color] = status(avg);
                const rows = g.skills.map(id => {
                    const s = skills[id];
                    const lecture = s.lecture
                        ? (slides[s.lecture]
                            ? ` <a href="${slides[s.lecture]}">Lecture ${String(s.lecture).padStart(2, "0")}</a>`
                            : ` <span>Lecture ${String(s.lecture).padStart(2, "0")}</span>`)
                        : "";
                    return `<li><span>${escape(s.description)}${lecture}</span>${bar(score(id))}
                        <button type="button" class="study-practice" data-skill="${id}">Practice</button></li>`;
                }).join("");
                return `<details class="study-topic" data-group="${escape(g.name)}"${open.has(g.name) ? " open" : ""}>
                    <summary><span class="study-name">${escape(g.name[0].toUpperCase() + g.name.slice(1))}</span>${bar(avg)}
                    <span class="study-state" style="color:${color}">${label}</span></summary>
                    <ul class="study-skill-list">${rows}</ul></details>`;
            }).join("");
        }

        study.addEventListener("click", event => {
            const b = event.target.closest("button");
            if (!b || card.contains(b)) { return; }
            if (b.dataset.act === "skills") {
                const panel = $(".study-skills");
                panel.hidden = !panel.hidden;
                b.setAttribute("aria-expanded", String(!panel.hidden));
                b.textContent = panel.hidden ? "Your skills" : "Hide skills";
            } else if (b.dataset.act === "forget") {
                if (b.dataset.sure) {
                    record = freshRecord();
                    save(STORE, record);
                    renderTally();
                    renderSkills();
                    b.textContent = "Forget my progress";
                    delete b.dataset.sure;
                    pick();
                } else {
                    b.dataset.sure = "1";
                    b.textContent = "Tap again to forget it all";
                }
            } else if (b.dataset.skill) {
                focus = b.dataset.skill;
                pick();
                card.scrollIntoView({ block: "start", behavior: "smooth" });
            }
        });

        // ---- modes ------------------------------------------------------------------

        function setMode(mode) {
            const studying = mode === "study";
            tabs.querySelectorAll("button").forEach(b =>
                b.setAttribute("aria-selected", String(b.dataset.mode === mode)));
            study.hidden = !studying;
            list.classList.toggle("study-hidden", studying);
            if (studying) {
                if (!current) { pick(); }
            } else {
                putBack();
                current = null;
            }
            save(MODE, mode);
        }
        tabs.addEventListener("click", event => {
            const b = event.target.closest("button[data-mode]");
            if (b) { setMode(b.dataset.mode); }
        });

        // the hardest-problems switch: in study mode, a new problem if the one
        // being asked isn't one of them
        if (filter) {
            filter.addEventListener("click", () => {
                setTimeout(() => {
                    if (!study.hidden && (!current || (hardOnly() && !current.hard))) { pick(); }
                }, 0);
            });
        }

        renderTally();
        renderSkills();
        setMode(load(MODE, "browse") === "study" ? "study" : "browse");
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start);
    } else {
        start();
    }
})();
