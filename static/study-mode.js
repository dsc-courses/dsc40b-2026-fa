// Study mode on the practice-set pages (practice/quiz-01.html, ...).
//
// A "Browse | Study" pair of tabs goes above the hardest-problems switch, and
// the set's topics move below the switch, shown only while browsing.
// Browse is the page as practicebank writes it. Study hides the list and asks
// one problem at a time: the problem's own element is moved from the list into
// a card (and back when the student moves on), with its solutions hidden.
//
// - Multiple-choice and select-all parts are checked against the correct
//   choices, which practicebank marks with data-correct (0.1.16 and later). A
//   problem whose parts are all like that is graded automatically; any other
//   is graded by the student: show the solution, then Got it / Partly /
//   Missed it.
// - Each skill has a probability that the student knows it, kept in this
//   browser's localStorage (and nowhere else), from Bayesian knowledge
//   tracing: each answer on a problem that tests the skill moves it, allowing
//   for lucky guesses (likelier on multiple choice, unlikelier on 🌶️
//   problems) and slips. A skill is "Strong" at 95% after at least 3 answers,
//   which takes about 3 right answers in a row; a skill fades back over days
//   without practice, more slowly the more often it's been right. See
//   "mastery" below.
// - The next problem is chosen by skill: a missed problem comes back a few
//   problems later; otherwise the weakest skill, preferring problems not seen
//   yet, and 🌶️ problems only once a skill is going well.
//   The hardest-problems switch is hidden while studying, and doesn't apply.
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

  // shown above the first problem to a student with no progress yet, in
  // place of the reason for the problem; {topic} is the first problem's topic,
  // and **...** is bold
  // INTRO-START
  const INTRO = "In **Study Mode**, you'll be given one problem at a time. Try the problem, look at the solution, and say whether you got it right or wrong. As you answer more problems, Study Mode will learn your strengths and weaknesses and give you problems that cover the topics and skills you need to work on. Check \"Your Progress\" below to see which skills you've mastered and which ones need work.";
  // INTRO-END
  // ---- mastery: Bayesian knowledge tracing, per skill ----------------------
  // the chance a student knows a skill before answering anything on it
  const PRIOR = 0.2;
  // the chance of learning it from answering a problem on it (and reading
  // its solution)
  const LEARN = 0.15;
  // the chance of a right answer without knowing the skill: 1 in k on a
  // multiple-choice question with k choices, GUESS_SELECT on a select-all,
  // GUESS_SELF on a problem the student grades themselves; halved on a 🌶️
  // problem
  const GUESS_SELECT = 0.1;
  const GUESS_SELF = 0.15;
  // the chance of a wrong answer despite knowing it (doubled on a 🌶️ problem)
  const SLIP = 0.1;
  // a problem's supporting skills move this much of the way a main skill does
  const SUPPORTING = 0.3;
  // "Strong" at this probability, after at least STRONG_AFTER answers;
  // "Review" below REVIEW
  const STRONG = 0.95;
  const STRONG_AFTER = 3;
  const REVIEW = 0.4;
  // without practice, what's known above PRIOR halves in this many days per
  // right answer on the skill (at most HALF_LIFE_MAX days)
  const HALF_LIFE_PER_RIGHT = 4;
  const HALF_LIFE_MAX = 30;
  const DAY = 24 * 60 * 60 * 1000;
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
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {}
  }

  function freshRecord() {
    return { turn: 0, skills: {}, problems: {} };
  }

  function start() {
    const set = document.querySelector(".prose:has(> .practicebank-problems)");
    const list = set && set.querySelector(":scope > .practicebank-problems");
    if (!list) {
      return;
    }
    // practice sets only (practice/<set>.html), not the per-tag pages
    const page = location.pathname
      .split("/")
      .pop()
      .replace(/\.html$/, "");
    if (location.pathname.includes("/tags/")) {
      return;
    }

    fetch("problems.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((index) => {
        if (
          !index.tagsets ||
          !index.tagsets.some((t) => t.identifier === page)
        ) {
          return;
        }
        setUp(set, list, index);
      })
      .catch(() => {});
  }

  function setUp(set, list, index) {
    const info = {};
    for (const p of index.problems) {
      info[p.number] = p;
    }
    const skills = index.skills || {};
    const slides = {};
    for (const l of index.lectures || []) {
      slides[l.number] = l.slides;
    }

    // the problems on the page, by number
    const problems = [];
    for (const el of list.querySelectorAll(":scope > .problem-outer")) {
      const m = (el.querySelector("h2") || {}).textContent?.match(
        /Problem #(\w+)/,
      );
      if (!m) {
        continue;
      }
      const p = info[m[1]] || {};
      problems.push({
        n: m[1],
        el: el,
        main: p.main_skills || [],
        supporting: p.supporting_skills || [],
        hard: (el.dataset.badges || "").split(" ").includes("hard"),
      });
    }
    if (!problems.length) {
      return;
    }
    const byNumber = {};
    for (const p of problems) {
      byNumber[p.n] = p;
    }
    // the skills the page's problems test, main or supporting, in
    // skills.yaml's order, by group
    const used = new Set(
      problems.flatMap((p) => [...p.main, ...p.supporting]),
    );
    const groups = [];
    for (const [id, s] of Object.entries(skills)) {
      if (!used.has(id)) {
        continue;
      }
      let g = groups.find((g) => g.name === s.group);
      if (!g) {
        g = { name: s.group, skills: [] };
        groups.push(g);
      }
      g.skills.push(id);
    }

    let record = load(STORE, freshRecord());
    let current = null; // the problem being asked
    let placeholder = null; // where its element goes back to in the list
    let why = "";
    let intro = ""; // the introduction, for a student with no progress yet
    let focus = null; // a skill the student asked to practice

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
            <p class="study-intro" data-part="intro" hidden></p>
            <div class="study-head">
                <span class="study-tally">
                    <span><i class="study-dot" style="background:var(--s-green)"></i><b data-tally="got">0</b> got</span>
                    <span><i class="study-dot" style="background:var(--s-amber)"></i><b data-tally="part">0</b> partly</span>
                    <span><i class="study-dot" style="background:var(--s-red)"></i><b data-tally="miss">0</b> missed</span>
                </span>
                <span class="study-spacer"></span>
                <button type="button" class="study-ghost" data-act="skills" aria-expanded="false">Your progress</button>
            </div>
            <div class="study-skills" hidden>
                <h3>Your progress</h3>
                  <p class="study-hint">
                    Every problem in this practice bank has been annotated with the specific skills needed to solve it.
                    As you study, your progress on each skill is updated.
                    You can see your progress on each skill here.
        </p>

                <div class="study-overall" data-part="overall"></div>
                <div data-part="topics"></div>
                <div class="study-panel-foot">
                    <button type="button" class="study-reset" data-act="forget">Reset progress…</button>
                    <span>Saved in this browser only.</span></div>
            </div>
            <p class="study-why" data-part="why"></p>
            <div class="study-card" data-part="card"></div>`;
    list.before(study);

    // the set's topics ("Tags in this problem set:" and its list) go
    // below the tabs and the hardest-problems switch, and show only
    // while browsing
    const topicsLabel = set.querySelector(":scope > p:has(+ ul)");
    const topics = topicsLabel
      ? [topicsLabel, topicsLabel.nextElementSibling]
      : [];
    topics.forEach((el) => study.before(el));

    const $ = (sel) => study.querySelector(sel);
    const card = $('[data-part="card"]');

    // ---- the record --------------------------------------------------------

    // each skill's record: k, the probability the student knows it as of
    // their last answer on it (at time t); n, their answers on it; right,
    // their right answers on it. a record from before knowledge tracing
    // (with a score instead) starts over.
    function skillRecord(id) {
      const r = record.skills[id];
      return r && typeof r.k === "number" ? r : null;
    }
    // the probability the student knows a skill now, after fading since their
    // last answer on it; null if they haven't answered anything on it
    function known(id) {
      const r = skillRecord(id);
      if (!r) {
        return null;
      }
      const days = Math.max(0, (Date.now() - (r.t || Date.now())) / DAY);
      const halfLife = Math.min(
        HALF_LIFE_MAX,
        HALF_LIFE_PER_RIGHT * Math.max(1, r.right),
      );
      return PRIOR + Math.max(0, r.k - PRIOR) * Math.pow(0.5, days / halfLife);
    }
    // whether a skill has faded since its last answer: it was "Strong" then,
    // and isn't now
    function faded(id) {
      const r = skillRecord(id);
      return !!r && r.n >= STRONG_AFTER && r.k >= STRONG && known(id) < STRONG;
    }

    // the chance of a right answer to p without knowing its skills
    function guessRate(p, auto) {
      let g = GUESS_SELF;
      if (auto) {
        g = 1;
        for (const group of choiceGroups(p.el)) {
          const radios = group.querySelectorAll('input[type="radio"]').length;
          g = Math.min(g, radios ? 1 / radios : GUESS_SELECT);
        }
      }
      return p.hard ? g / 2 : g;
    }

    // one answer's evidence about a skill: Bayes' rule on a right or wrong
    // answer ("partly" is halfway between the two), then the chance of
    // having learned it from the problem
    function update(k, g, guess, slip) {
      const ifRight = (k * (1 - slip)) / (k * (1 - slip) + (1 - k) * guess);
      const ifWrong = (k * slip) / (k * slip + (1 - k) * (1 - guess));
      const post =
        g === "got" ? ifRight : g === "miss" ? ifWrong : (ifRight + ifWrong) / 2;
      return post + (1 - post) * LEARN;
    }

    // auto: whether the answer was checked against the correct choices (else
    // the student graded it)
    function grade(g, auto) {
      record.turn++;
      const p = current;
      record.problems[p.n] = {
        last: record.turn,
        grade: g,
        again: g === "got" ? null : record.turn + AGAIN[g],
      };
      const guess = guessRate(p, auto);
      const slip = p.hard ? SLIP * 2 : SLIP;
      const now = Date.now();
      const learn = (id, weight) => {
        const before = known(id) ?? PRIOR;
        const after = update(before, g, guess, slip);
        const r = skillRecord(id) || { n: 0, right: 0 };
        record.skills[id] = {
          k: before + weight * (after - before),
          n: r.n + 1,
          right: r.right + (g === "got" ? 1 : 0),
          t: now,
        };
      };
      const touched = [...new Set([...p.main, ...p.supporting])].filter(
        (id) => skills[id],
      );
      // each skill's status, color and probability before the answer
      const before = Object.fromEntries(
        touched.map((id) => [
          id,
          { label: status(id)[0], color: status(id)[1], k: known(id) ?? 0 },
        ]),
      );
      const topicsWereStrong = new Set(
        groups
          .filter((g) => statusOf(g.skills)[0] === "Strong")
          .map((g) => g.name),
      );
      for (const id of p.main) {
        learn(id, 1);
      }
      for (const id of p.supporting) {
        if (!p.main.includes(id)) {
          learn(id, SUPPORTING);
        }
      }
      save(STORE, record);
      renderTally();
      renderSkills();
      return {
        skills: touched.map((id) => ({
          id: id,
          main: p.main.includes(id),
          before: before[id].label,
          beforeColor: before[id].color,
          beforeK: before[id].k,
        })),
        topics: groups.filter(
          (g) =>
            !topicsWereStrong.has(g.name) && statusOf(g.skills)[0] === "Strong",
        ),
      };
    }

    // after an answer, on the card: the skills the problem tested, each with
    // its bar (moving from before the answer to now) and its status, and
    // a line for each skill or topic the answer made "Strong"
    function feedback(result) {
      const box = document.createElement("div");
      box.className = "study-feedback";
      const rows = result.skills
        .map((r) => {
          const [label, color] = status(r.id);
          const cheer =
            label === "Strong" && r.before !== "Strong"
              ? `<p class="study-cheer">🎉 You're now strong in this skill!</p>`
              : "";
          return `<li${r.main ? "" : ' class="study-supporting"'}>
                    <p class="study-skill-desc">${escape(skills[r.id].description)}</p>
                    <div class="study-skill-meta">${grow(r)}
                    <span class="study-skill-state" style="color:${color}">${label}</span>
                    ${answerCount(r.id)}</div>${cheer}</li>`;
        })
        .join("");
      const topics = result.topics
        .map(
          (g) =>
            `<p class="study-cheer">🎉 You're now strong in every ${escape(g.name)} skill!</p>`,
        )
        .join("");
      box.innerHTML = `<h4>${result.skills.length === 1 ? "The skill" : "Skills"} this problem tested</h4>
                       <ul class="study-skill-list">${rows}</ul>${topics}`;
      // the bars grow (or shrink) from before the answer to now, once the
      // box is in view: it's below the solution, so it may be off screen
      // until the student scrolls to it. (always animated, even with reduced
      // motion: a bar changing length in place isn't the kind of motion that
      // setting is about)
      const growAll = () =>
        box.querySelectorAll(".study-grow").forEach((i) => {
          i.style.width = i.dataset.width;
          i.style.background = i.dataset.color;
        });
      if ("IntersectionObserver" in window) {
        const seen = new IntersectionObserver(
          (entries) => {
            if (entries.some((e) => e.isIntersecting)) {
              seen.disconnect();
              setTimeout(growAll, 250);
            }
          },
          { threshold: 0.6 },
        );
        // the box is added to the card just after this returns
        requestAnimationFrame(() => seen.observe(box));
      } else {
        requestAnimationFrame(() => requestAnimationFrame(growAll));
      }
      return box;
    }
    // a skill's bar as it was before the answer, set to change to now
    function grow(r) {
      const [, color] = status(r.id);
      const now = Math.max(known(r.id) ?? 0, 0.04) * 100;
      const was = Math.max(r.beforeK, 0.04) * 100;
      return `<span class="study-bar"><i class="study-grow" style="width:${was}%;background:${r.beforeColor}"
                data-width="${now}%" data-color="${color}"></i></span>`;
    }

    // ---- choosing the next problem ------------------------------------------

    function skillName(id) {
      const s = skills[id];
      return s ? s.group : id;
    }

    function pick() {
      let pool = problems;
      if (focus) {
        // the problems it's the point of, or, for a skill that only ever
        // supports another, the problems that use it
        let f = pool.filter((p) => p.main.includes(focus));
        if (!f.length) {
          f = pool.filter((p) => p.supporting.includes(focus));
        }
        if (f.length) {
          pool = f;
        } else {
          focus = null;
        }
      }
      if (!pool.length) {
        show(null);
        return;
      }

      const turn = record.turn;
      const recent = (p) =>
        record.problems[p.n] && record.problems[p.n].last > turn - 4;
      let candidates = pool.filter((p) => p !== current && !recent(p));
      if (!candidates.length) {
        candidates = pool.filter((p) => p !== current);
      }
      if (!candidates.length) {
        candidates = pool;
      }

      // a missed (or partly) problem whose time has come comes back first
      const due = candidates
        .filter(
          (p) =>
            record.problems[p.n] &&
            record.problems[p.n].again !== null &&
            record.problems[p.n].again <= turn,
        )
        .sort(
          (a, b) => record.problems[a.n].again - record.problems[b.n].again,
        );
      if (due.length && !focus) {
        const p = due[0];
        const ago = turn - record.problems[p.n].last;
        why = `you ${record.problems[p.n].grade === "miss" ? "missed" : "partly got"} it ${ago} problem${ago === 1 ? "" : "s"} ago, so it's back.`;
        return show(p);
      }

      // otherwise, by how much the problem's skills need practice
      const need = (p) => {
        // the problem's weakest main skill; one not seen yet counts as
        // needing practice
        const s = p.main.length
          ? Math.min(...p.main.map((id) => known(id) ?? 0.45))
          : 0.45;
        let v = 1 - s;
        const r = record.problems[p.n];
        if (!r) {
          v += 0.25;
        } // not seen yet
        else if (r.grade === "got") {
          v -= 0.5;
        }
        if (p.hard && s < 0.6) {
          v -= 0.3;
        } // 🌶️ once it's going well
        return v + Math.random() * 0.15; // so the same history doesn't always pick the same problem
      };
      candidates.sort((a, b) => need(b) - need(a));
      const p = candidates[0];
      // its weakest main skill, the one it was chosen for
      const id = p.main.length
        ? p.main.reduce((a, b) => ((known(b) ?? -1) < (known(a) ?? -1) ? b : a))
        : null;
      const s = id ? known(id) : null;
      const name = focus ? skillName(focus) : id ? skillName(id) : "this set";
      // the topic (the skill's group) names it; the skills panel has the
      // skill's full description
      why = focus
        ? `Practicing one ${name} skill, as you asked.`
        : s === null
            ? `it tests a ${name} skill you haven't practiced yet.`
            : s < REVIEW
              ? `it tests a ${name} skill you missed on an earlier problem.`
              : faded(id)
                ? `it tests a ${name} skill you haven't practiced in a while.`
                : status(id)[0] !== "Strong"
                  ? `it tests a ${name} skill you're still working on.`
                  : `it tests a ${name} skill you know, to keep it fresh.`;
      // a student with no progress in this set yet gets the introduction
      // instead (the record is shared by every set, so check this set's)
      intro =
        !focus && !problems.some((q) => record.problems[q.n])
          ? INTRO.replaceAll("{topic}", name)
          : "";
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
        card.innerHTML =
          '<p class="study-empty">No problems here match. Turn off the hardest-problems switch to see them all.</p>';
        whyEl.hidden = true;
        $('[data-part="intro"]').hidden = true;
        return;
      }
      const introEl = $('[data-part="intro"]');
      introEl.hidden = !intro;
      // **...** in the introduction is bold
      introEl.textContent = "";
      intro.split("**").forEach((part, i) => {
        if (i % 2) {
          const b = document.createElement("b");
          b.textContent = part;
          introEl.append(b);
        } else {
          introEl.append(part);
        }
      });
      whyEl.hidden = !!intro;
      // "Why this problem:" before the reason (practicing one skill, the
      // student chose it, so it needs no reason)
      whyEl.textContent = "";
      const text = document.createElement("span");
      if (!focus) {
        const label = document.createElement("b");
        label.textContent = "Why this problem: ";
        text.append(label);
      }
      text.append(why);
      whyEl.append(text);
      if (focus) {
        const stop = document.createElement("button");
        stop.type = "button";
        stop.textContent = "Stop";
        stop.addEventListener("click", () => {
          focus = null;
          pick();
        });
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
      p.el.querySelectorAll("details").forEach((d) => {
        d.open = true;
      });
      p.el
        .querySelectorAll(".choice")
        .forEach((c) => c.classList.remove("study-right", "study-wrong"));
      p.el.querySelectorAll("input.choice").forEach((i) => {
        i.checked = false;
        i.disabled = false;
      });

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
      return [
        ...scope.querySelectorAll(".multiple-choices, .multiple-select"),
      ].filter((g) => g.querySelector(".choice[data-correct]"));
    }
    function autoGradable(p) {
      return parts(p).every((part) => choiceGroups(part).length > 0);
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
          if (correct) {
            c.classList.add("study-right");
          }
          if (input && input.checked && !correct) {
            c.classList.add("study-wrong");
          }
          if (input && input.checked !== correct) {
            ok = false;
          }
          if (input) {
            input.disabled = true;
          }
        }
        if (ok) {
          right++;
        }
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
      if (top < 0) {
        window.scrollBy({ top: top - 16, behavior: "smooth" });
      }
    }

    card.addEventListener("click", (event) => {
      const b = event.target.closest("button[data-act]");
      if (!b) {
        return;
      }
      const act = b.dataset.act;
      if (act === "skip") {
        next();
        return;
      }
      if (act === "check") {
        const fraction = markChoices(current);
        const g = fraction === 1 ? "got" : fraction > 0 ? "part" : "miss";
        const result = grade(g, true);
        reveal();
        const actions = card.querySelector(".study-actions");
        actions.innerHTML =
          '<button type="button" class="study-btn study-primary" data-act="next">Next problem →</button>';
        const verdict = document.createElement("p");
        verdict.className =
          "study-verdict " + (g === "got" ? "study-ok" : "study-no");
        verdict.textContent =
          g === "got"
            ? "Correct!"
            : g === "part"
              ? "Partly right."
              : "Not quite.";
        actions.before(verdict);
        actions.before(feedback(result));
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
      if (act === "got" || act === "part" || act === "miss") {
        const result = grade(act, false);
        const gradeBox = card.querySelector(".study-grade");
        gradeBox.outerHTML = `<div class="study-actions">
            <button type="button" class="study-btn study-primary" data-act="next">Next problem →</button></div>`;
        card.querySelector(".study-actions").before(feedback(result));
        return;
      }
      if (act === "next") {
        next();
      }
    });

    // ---- the tally and the skills panel ------------------------------------------

    function renderTally() {
      const counts = { got: 0, part: 0, miss: 0 };
      for (const p of problems) {
        const r = record.problems[p.n];
        if (r) {
          counts[r.grade]++;
        }
      }
      for (const k in counts) {
        $(`[data-tally="${k}"]`).textContent = counts[k];
      }
    }

    // a skill's status: [label, color]
    function status(id) {
      const k = known(id);
      if (k === null) {
        return ["Not started", "var(--s-faint)"];
      }
      if (k >= STRONG && skillRecord(id).n >= STRONG_AFTER) {
        return ["Strong", "var(--s-green)"];
      }
      if (k < REVIEW) {
        return ["Review", "var(--s-red)"];
      }
      return ["Getting there", "var(--s-amber)"];
    }
    // a topic's (or the whole set's) status, from its skills': "Strong" when
    // all of them are, "Not started" when none is started, else "Getting
    // there" (its bar shows which skills need review)
    function statusOf(ids) {
      const labels = ids.map((id) => status(id)[0]);
      if (labels.every((l) => l === "Not started")) {
        return ["Not started", "var(--s-faint)"];
      }
      if (labels.every((l) => l === "Strong")) {
        return ["Strong", "var(--s-green)"];
      }
      return ["Getting there", "var(--s-amber)"];
    }
    // a skill's bar: as long as the probability it's known, in its status's
    // color
    function bar(id) {
      const [, color] = status(id);
      const w = known(id) ?? 0;
      return `<span class="study-bar"><i style="width:${Math.max(w, 0.04) * 100}%;background:${color}"></i></span>`;
    }
    // a topic's (or the whole set's) bar: a segment per skill, in its
    // status's color, strong ones first, then getting there, then review;
    // skills not started leave the track empty
    const ORDER = ["Strong", "Getting there", "Review"];
    function segments(ids) {
      const parts = ids
        .map((id) => status(id))
        .filter(([label]) => label !== "Not started")
        .sort(([a], [b]) => ORDER.indexOf(a) - ORDER.indexOf(b))
        .map(
          ([, color]) =>
            `<i style="width:${100 / ids.length}%;background:${color}"></i>`,
        )
        .join("");
      // (no lines between the segments when there are many)
      return `<span class="study-bar study-segments${ids.length > 12 ? " study-many" : ""}">${parts}</span>`;
    }
    // "2 of 5 skills strong", for a topic or the whole set
    function strongCount(ids) {
      const n = ids.filter((id) => status(id)[0] === "Strong").length;
      return `<span class="study-count">${n} of ${ids.length} skill${ids.length === 1 ? "" : "s"} strong</span>`;
    }
    // "3 problems tried", for a skill: the problems answered that test it
    function answerCount(id) {
      const r = skillRecord(id);
      const n = r ? r.n : 0;
      return `<span class="study-count">${n} problem${n === 1 ? "" : "s"} tried</span>`;
    }
    function escape(text) {
      const d = document.createElement("span");
      d.textContent = text;
      return d.innerHTML;
    }

    function renderSkills() {
      const holder = $('[data-part="topics"]');
      const open = new Set(
        [...holder.querySelectorAll(".study-topic[open]")].map(
          (d) => d.dataset.group,
        ),
      );
      // the whole set: every skill the page's problems test
      const all = groups.flatMap((g) => g.skills);
      const [allLabel, allColor] = statusOf(all);
      // (with only one topic, Overall would repeat that topic's row)
      const overall = $('[data-part="overall"]');
      overall.hidden = groups.length < 2;
      overall.innerHTML =
        `<span class="study-name">Overall${strongCount(all)}</span>${segments(all)}
         <span class="study-state" style="color:${allColor}">${allLabel}</span>`;

      holder.innerHTML = groups
        .map((g) => {
          const [label, color] = statusOf(g.skills);
          const rows = g.skills
            .map((id) => {
              const s = skills[id];
              const lecture = s.lecture
                ? slides[s.lecture]
                  ? `<a href="${slides[s.lecture]}">Lecture ${String(s.lecture).padStart(2, "0")}</a>`
                  : `<span>Lecture ${String(s.lecture).padStart(2, "0")}</span>`
                : "";
              // the description, and under it the skill's own bar and
              // status, its lecture, and "Practice"
              const [label, color] = status(id);
              return `<li><p class="study-skill-desc">${escape(s.description)}</p>
                        <div class="study-skill-meta">${bar(id)}
                        <span class="study-skill-state" style="color:${color}">${label}</span>
                        ${answerCount(id)}
                        ${lecture}
                        <button type="button" class="study-practice" data-skill="${id}">Practice</button></div></li>`;
            })
            .join("");
          return `<details class="study-topic" data-group="${escape(g.name)}"${open.has(g.name) ? " open" : ""}>
                    <summary><span class="study-name">${escape(g.name[0].toUpperCase() + g.name.slice(1))}${strongCount(g.skills)}</span>${segments(g.skills)}
                    <span class="study-state" style="color:${color}">${label}</span></summary>
                    <ul class="study-skill-list">${rows}</ul></details>`;
        })
        .join("");
    }

    study.addEventListener("click", (event) => {
      const b = event.target.closest("button");
      if (!b || card.contains(b)) {
        return;
      }
      if (b.dataset.act === "skills") {
        const panel = $(".study-skills");
        panel.hidden = !panel.hidden;
        b.setAttribute("aria-expanded", String(!panel.hidden));
        b.textContent = panel.hidden ? "Your progress" : "Hide progress";
      } else if (b.dataset.act === "forget") {
        if (b.dataset.sure) {
          record = freshRecord();
          save(STORE, record);
          renderTally();
          renderSkills();
          b.textContent = "Reset progress…";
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
      tabs
        .querySelectorAll("button")
        .forEach((b) =>
          b.setAttribute("aria-selected", String(b.dataset.mode === mode)),
        );
      study.hidden = !studying;
      topics.forEach((el) => {
        el.hidden = studying;
      });
      if (filter) {
        filter.classList.toggle("study-hidden", studying);
      }
      list.classList.toggle("study-hidden", studying);
      if (studying) {
        if (!current) {
          pick();
        }
      } else {
        putBack();
        current = null;
      }
      save(MODE, mode);
    }
    tabs.addEventListener("click", (event) => {
      const b = event.target.closest("button[data-mode]");
      if (b) {
        setMode(b.dataset.mode);
      }
    });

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
