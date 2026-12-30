import React from 'react';
import BackgroundImages from './BackgroundImages';

const AboutSection = () => {
  return (
    <section className="relative min-h-screen mb-8" aria-labelledby="about-title">
      <BackgroundImages />
      <div className="relative z-10 bg-white/80 dark:bg-gray-900/80 min-h-screen py-12">
        <div className="max-w-4xl mx-auto px-4">
          <h1 id="about-title" className="text-3xl font-bold text-gray-900 dark:text-white mb-4">
            About MediDocs Uganda
          </h1>
          <div className="space-y-6 text-gray-700 dark:text-gray-200">
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-md p-6 space-y-4">
              <p>
                MediDocs is a digital learning platform that helps students access and organise
                educational resources for medicine, nursing, pharmacy, clinical medicine,
                medical laboratory science, and related health-sciences programmes.
              </p>
              <p>
                The platform brings course-organised study materials and revision tools into
                one place. Its purpose is to make it easier for learners to find relevant
                learning resources, review topics, and support their independent study.
              </p>
              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">Learning resources and tools</h2>
              <ul className="list-disc list-inside space-y-2">
                <li>Course, semester, and course-unit organised study materials.</li>
                <li>Lecture notes, revision resources, and available past papers.</li>
                <li>Study support features such as quizzes, flashcards, and notes where available.</li>
                <li>Search and learning assistance features to help users explore educational content.</li>
              </ul>
              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">Educational purpose</h2>
              <p>
                MediDocs is an educational resource. Its materials are intended to support
                learning and revision; they do not replace formal instruction, approved
                clinical guidance, professional judgement, or advice from a qualified
                healthcare professional. Users should verify clinical information against
                current authoritative references and the guidance of their institution.
              </p>
              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">Who can use MediDocs?</h2>
              <p>
                MediDocs is intended for students and other learners interested in health
                sciences, particularly those studying or preparing for health-related
                programmes in Uganda. Availability of particular resources and features may
                vary.
              </p>
              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">Contact and feedback</h2>
              <p>
                Questions, corrections, feedback, and resource requests are welcome. Visit
                our <a className="text-emerald-700 dark:text-emerald-400 underline" href="/contact">Contact page</a>
                {' '}or email <a className="text-emerald-700 dark:text-emerald-400 underline" href="mailto:kaigwaakram123@gmail.com">kaigwaakram123@gmail.com</a>.
              </p>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Website: medidocs.onrender.com · Based in Kampala, Uganda.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default AboutSection;
