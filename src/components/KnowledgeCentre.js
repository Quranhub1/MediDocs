import React, { useMemo, useState } from 'react';

const articles = [
  {
    slug: 'how-to-study-pharmacology-effectively',
    category: 'Pharmacy education',
    title: 'How to Study Pharmacology Effectively',
    description: 'A structured approach to drug classes, mechanisms, indications, contraindications and safe revision.',
    sections: [
      ['Start with the drug class', 'Organise medicines by therapeutic class before memorising individual names. For each class, identify the shared mechanism, common clinical uses and important differences between members. A comparison table helps reveal patterns and prevents isolated memorisation.'],
      ['Use a repeatable drug profile', 'For each medicine, revise its generic name, class, mechanism of action, approved uses, important contraindications, common adverse effects, interactions and monitoring considerations. Separate common effects from serious reactions that require urgent assessment.'],
      ['Connect theory to practice', 'Use lecture notes, formularies and supervised case discussions to understand why a medicine may be selected. Check local guidelines and the current product information because recommendations, availability and restrictions can change.'],
      ['Test recall and correct gaps', 'Use spaced repetition, flashcards and short quizzes. Explain a mechanism in your own words, then revisit the topics you could not explain accurately. Never use a study summary as a substitute for a prescriber’s decision or an authoritative reference.']
    ]
  },
  {
    slug: 'understanding-antibiotic-stewardship',
    category: 'Clinical learning',
    title: 'Understanding Antibiotic Stewardship',
    description: 'Why responsible antibiotic use matters and what students should understand about resistance.',
    sections: [
      ['What stewardship means', 'Antibiotic stewardship is a coordinated approach to using antibiotics only when indicated and selecting an appropriate agent, dose, route and duration. The goal is to improve patient outcomes while reducing avoidable adverse effects and the development of antimicrobial resistance.'],
      ['Understand the decision pathway', 'Clinical decisions consider the likely infection source, severity, patient factors, local resistance patterns, microbiology results and current treatment guidance. Cultures may be appropriate before treatment when this does not cause an unsafe delay.'],
      ['Review and document', 'Treatment should be reassessed when new clinical information becomes available. A review may support narrowing therapy, changing route, stopping an unnecessary antibiotic or continuing treatment for a justified duration. Document the reasoning and follow local policy.'],
      ['The student’s role', 'Students can practise identifying inappropriate self-medication, incomplete courses, sharing antibiotics and use for viral illnesses. Actual treatment decisions belong to qualified clinicians using current local guidelines and patient-specific assessment.']
    ]
  },
  {
    slug: 'preparing-for-osce-examinations',
    category: 'Nursing and clinical skills',
    title: 'Preparing for OSCE Examinations',
    description: 'A practical framework for station timing, communication, infection prevention and clinical skills practice.',
    sections: [
      ['Practise a consistent opening', 'Read the station instructions carefully, introduce yourself, confirm the patient’s identity where relevant, explain the task and obtain consent. Maintain privacy, communicate respectfully and check whether the patient is comfortable before proceeding.'],
      ['Use a safety-first sequence', 'For practical stations, practise hand hygiene, appropriate personal protective equipment, equipment checks and safe disposal. Follow the exact sequence taught by your institution and the applicable national or facility protocol.'],
      ['Think aloud appropriately', 'Explain key steps in clear language so the examiner can follow your reasoning. If a finding is abnormal or a task is outside your competence, state that you would seek assistance rather than improvising.'],
      ['Review performance', 'Use a checklist and timed practice. After each station, record one strength, one missed step and one action for the next attempt. Practise with peers, but verify technique against current teaching materials and approved clinical guidance.']
    ]
  },
  {
    slug: 'infection-prevention-healthcare-settings',
    category: 'Clinical learning',
    title: 'Infection Prevention in Healthcare Settings',
    description: 'Core concepts in hand hygiene, standard precautions, PPE and safe handling of clinical equipment.',
    sections: [
      ['Apply standard precautions', 'Standard precautions are used for every patient, regardless of known infection status. They include hand hygiene, risk-based personal protective equipment, respiratory hygiene, safe injection practices, environmental cleaning and appropriate handling of equipment and waste.'],
      ['Choose PPE based on risk', 'Gloves, gowns, masks and eye protection are selected according to the anticipated exposure and the transmission-based precautions required. Gloves do not replace hand hygiene. PPE must be put on and removed in the sequence taught by the facility.'],
      ['Protect sharps safety', 'Avoid recapping used needles unless a specific approved procedure requires it. Dispose of sharps immediately in an appropriate puncture-resistant container and report injuries or exposure promptly through the facility process.'],
      ['Use local protocols', 'Infection prevention procedures should follow current Ministry of Health guidance and facility policy. This article is an educational overview, not a replacement for practical training or an institutional infection-control procedure.']
    ]
  },
  {
    slug: 'medical-calculations-study-guide',
    category: 'Pharmacy education',
    title: 'A Study Guide to Medical and Pharmacy Calculations',
    description: 'Build accuracy with units, conversions, proportions and dimensional analysis.',
    sections: [
      ['Write the units first', 'Before calculating, identify the quantity requested and the units supplied. Keep units beside every value. Dimensional analysis helps show whether units cancel correctly and can expose a conversion error before it reaches the final answer.'],
      ['Convert carefully', 'Use a clear conversion factor and write each step. Distinguish milligrams from micrograms, millilitres from litres and percentage strength from other concentration expressions. Do not rely on mental shortcuts when the units or formulation are unfamiliar.'],
      ['Check plausibility', 'After calculating, check whether the result is in the expected unit and whether its magnitude is reasonable. Recalculate independently when possible. Follow the institution’s rounding rules and use a leading zero for values below one; avoid trailing zeros where they could be misread.'],
      ['Practise within scope', 'Calculation exercises are for learning. Real medicine preparation and administration require an authorised professional, a verified prescription or protocol, product-specific information and independent checks where required.']
    ]
  },
  {
    slug: 'how-to-read-medical-research',
    category: 'Study skills',
    title: 'How to Read and Evaluate Medical Research',
    description: 'Learn to identify the research question, study design, outcomes, limitations and relevance.',
    sections: [
      ['Identify the question', 'Start with the population, intervention or exposure, comparison and outcome. Check whether the research question is specific and whether the chosen study design can answer it. A randomised trial, cohort study and case-control study address different questions and have different limitations.'],
      ['Assess methods and results', 'Review how participants were selected, how outcomes were measured, how missing data were handled and whether confounding was considered. Distinguish relative effects from absolute effects and look at confidence intervals rather than relying only on a p-value.'],
      ['Look for bias and limitations', 'Consider selection bias, measurement bias, small sample sizes, short follow-up, conflicts of interest and whether the study population resembles the population to which you want to apply the findings. Association alone does not establish causation.'],
      ['Use evidence responsibly', 'A single paper rarely settles a clinical question. Compare findings with systematic reviews, current guidelines and local context. Students should cite sources accurately and avoid presenting preliminary findings as established clinical recommendations.']
    ]
  },
  {
    slug: 'building-effective-study-notes',
    category: 'Study skills',
    title: 'Building Effective Medical Study Notes',
    description: 'Turn lecture content into concise, reviewable notes without losing important context.',
    sections: [
      ['Organise by learning outcomes', 'Use course outcomes and unit objectives as the structure for your notes. This keeps revision aligned with what the course expects and makes it easier to identify missing topics.'],
      ['Summarise, do not transcribe', 'Rewrite key concepts in your own words. Use headings, diagrams, comparison tables and short examples. Keep definitions accurate and preserve important qualifiers, such as population, dose context, route or time period, when they matter.'],
      ['Link notes to trusted sources', 'Record the lecture, textbook, guideline or article used. Add the publication date or version for guidance that changes over time. This makes it easier to verify facts and update older notes.'],
      ['Schedule active review', 'After creating notes, close them and recall the main ideas. Return to the material over increasing intervals and use questions to find gaps. Share notes responsibly and respect copyright, privacy and institutional rules.']
    ]
  },
  {
    slug: 'digital-tools-for-health-sciences-students',
    category: 'Digital learning',
    title: 'Using Digital Learning Tools in Health Sciences',
    description: 'How to use online libraries, flashcards, quizzes and AI study assistants critically.',
    sections: [
      ['Choose tools for a learning purpose', 'A document library supports reference and reading; flashcards support recall; quizzes support retrieval practice; and a learning tracker can reveal consistency. Select a tool because it supports a defined learning outcome, not simply because it has many features.'],
      ['Verify digital information', 'Check the author, publisher, date, references and whether content reflects current local guidance. AI-generated explanations can contain errors, omissions or outdated information. Verify important facts against textbooks, official guidelines and qualified teaching staff.'],
      ['Protect personal information', 'Do not upload patient-identifiable information, confidential facility records or another person’s private data into public tools. Follow institutional rules and applicable privacy requirements when using cloud services.'],
      ['Keep learning active', 'Use technology to test understanding and organise study, not to replace clinical supervision or hands-on practice. Record questions that remain uncertain and discuss them with a lecturer or qualified professional.']
    ]
  }
];

const categories = ['All topics', ...Array.from(new Set(articles.map((article) => article.category)))];

const KnowledgeCentre = ({ onBack }) => {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All topics');
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return articles.filter((article) => {
      const matchesCategory = category === 'All topics' || article.category === category;
      const searchable = [article.title, article.description, article.category, ...article.sections.flat()].join(' ').toLowerCase();
      return matchesCategory && (!term || searchable.includes(term));
    });
  }, [query, category]);

  return (
    <section className="min-h-screen bg-gradient-to-br from-emerald-50 via-white to-teal-50 py-10 dark:from-gray-950 dark:via-gray-900 dark:to-gray-800">
      <div className="mx-auto max-w-6xl px-4 md:px-6">
        <button type="button" onClick={onBack} className="mb-6 text-sm font-semibold text-emerald-700 hover:text-emerald-900 dark:text-emerald-300">← Back to MediDocs</button>
        <header className="mb-8 max-w-3xl">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-emerald-700 dark:text-emerald-400">MediDocs Uganda · Learning resources</p>
          <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-gray-900 dark:text-white md:text-5xl">Knowledge Centre</h1>
          <p className="mt-4 text-base leading-7 text-gray-600 dark:text-gray-300">Evidence-aware study guides for pharmacy, nursing and health-sciences students. Explore practical learning methods, clinical foundations and responsible use of digital study tools.</p>
        </header>
        <div className="mb-7 rounded-2xl border border-emerald-100 bg-white p-4 shadow-sm dark:border-gray-700 dark:bg-gray-800">
          <label htmlFor="knowledge-search" className="mb-2 block text-sm font-semibold text-gray-800 dark:text-gray-100">Search study guides</label>
          <input id="knowledge-search" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search pharmacology, OSCE, infection prevention..." className="w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-gray-900 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 dark:border-gray-600 dark:bg-gray-900 dark:text-white" />
          <div className="mt-3 flex flex-wrap gap-2" aria-label="Filter by topic">
            {categories.map((item) => <button key={item} type="button" onClick={() => setCategory(item)} aria-pressed={category === item} className={`rounded-full border px-3 py-2 text-xs font-semibold transition ${category === item ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-gray-300 bg-white text-gray-700 hover:border-emerald-500 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200'}`}>{item}</button>)}
          </div>
          <p className="mt-3 text-xs text-gray-500 dark:text-gray-400" role="status">Showing {filtered.length} of {articles.length} study guides</p>
        </div>
        <div className="grid gap-5 md:grid-cols-2">
          {filtered.map((article) => (
            <article key={article.slug} id={article.slug} className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800 md:p-6">
              <p className="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">{article.category}</p>
              <h2 className="mt-2 text-xl font-bold text-gray-900 dark:text-white">{article.title}</h2>
              <p className="mt-2 text-sm leading-6 text-gray-600 dark:text-gray-300">{article.description}</p>
              <details className="mt-4 border-t border-gray-100 pt-3 dark:border-gray-700">
                <summary className="cursor-pointer text-sm font-semibold text-emerald-700 hover:text-emerald-900 dark:text-emerald-300">Read full study guide</summary>
                <div className="mt-4 space-y-4">
                  {article.sections.map(([heading, body]) => <section key={heading}><h3 className="font-semibold text-gray-900 dark:text-white">{heading}</h3><p className="mt-1 text-sm leading-7 text-gray-700 dark:text-gray-300">{body}</p></section>)}
                </div>
              </details>
            </article>
          ))}
        </div>
        {filtered.length === 0 && <p className="rounded-xl bg-white p-8 text-center text-gray-600 dark:bg-gray-800 dark:text-gray-300">No study guides match that search. Try another keyword or topic.</p>}
        <aside className="mt-8 rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm leading-6 text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
          <h2 className="font-bold">Educational use and clinical safety</h2>
          <p className="mt-1">These materials support general learning. They are not medical advice, diagnosis, prescribing instructions or a substitute for current national guidance, institutional protocols, qualified supervision or patient-specific clinical assessment. Always verify clinical information before applying it in practice.</p>
        </aside>
      </div>
    </section>
  );
};

export default KnowledgeCentre;
