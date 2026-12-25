import React from 'react';
import BackgroundImages from './BackgroundImages';

const PrivacySection = () => {
  return (
    <section className="relative min-h-screen mb-8">
      <BackgroundImages />
      <div className="relative z-10 bg-white/80 dark:bg-gray-900/80 min-h-screen py-12">
        <div className="max-w-4xl mx-auto px-4">
          <h1 className="text-3xl font-bold text-gray-900 dark:text-white mb-2">Privacy Policy</h1>
          <p className="text-sm text-gray-600 dark:text-gray-300 mb-6">Last updated: 25 December 2026</p>
          <div className="space-y-6 text-gray-700 dark:text-gray-200">
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-md p-6 space-y-4">
              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">1. Who we are</h2>
              <p>MediDocs Uganda ("MediDocs", "we", "our", or "us") is an online medical and health-sciences learning platform for students. This policy explains how information may be collected and used when you visit https://medidocs.onrender.com, create an account, contact us, or use our study tools.</p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">2. Information we collect</h2>
              <ul className="list-disc list-inside space-y-2">
                <li><strong>Account and contact information:</strong> details such as your name, email address, phone number, and messages that you choose to submit.</li>
                <li><strong>Study and service information:</strong> information needed to provide study features, manage subscriptions or payments, maintain platform security, and respond to support requests.</li>
                <li><strong>Technical and usage information:</strong> information that may be supplied by your browser or hosting and security services, such as device/browser details, IP address, pages requested, and timestamps.</li>
                <li><strong>Cookies and local storage:</strong> technologies used for essential site functionality, preferences, authentication, caching, and other features described in the website.</li>
              </ul>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">3. How we use information</h2>
              <ul className="list-disc list-inside space-y-2">
                <li>Operate, maintain, secure, and improve MediDocs.</li>
                <li>Provide account, study, document, and subscription features.</li>
                <li>Process or verify payments through the relevant payment provider.</li>
                <li>Respond to messages and provide support.</li>
                <li>Diagnose errors, prevent abuse, and meet legal obligations.</li>
              </ul>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">4. Service providers and sharing</h2>
              <p>We may share the minimum information needed with service providers that help us host the website, authenticate users, store data, deliver study features, process payments, or protect the service. We may also disclose information where required by law or necessary to protect users, the platform, or our legal rights. We do not sell personal information as a business model.</p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">5. Advertising and third-party cookies</h2>
              <p>MediDocs includes the Google AdSense publisher verification and advertising loader. Google ad serving remains subject to account and site approval, configuration, and applicable consent requirements. If ads are served, Google and other authorized advertising partners may use cookies, device identifiers, IP addresses, or similar technologies to deliver, measure, limit, or personalize ads, subject to their terms and applicable law. Third-party providers process information under their own privacy policies; their practices are not controlled by MediDocs.</p>
              <p>Google explains how it uses information from sites or apps that use its services in the <a className="text-emerald-700 dark:text-emerald-400 underline" href="https://policies.google.com/technologies/partner-sites" target="_blank" rel="noreferrer">Google Partner Sites policy</a>. You can review or change Google ad-personalization settings at <a className="text-emerald-700 dark:text-emerald-400 underline" href="https://adssettings.google.com/" target="_blank" rel="noreferrer">Google Ads Settings</a>. Ad availability and personalization may depend on your location, consent choices, browser settings, and the provider's policies.</p>
              <p>Ad placement is intended for public learning and content areas. We do not intend to place advertisements on account, administration, payment, or other non-content screens. Actual ad availability depends on approval and the provider's policies.</p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">6. Cookies and choices</h2>
              <p>You can manage or delete cookies through your browser settings. Blocking essential cookies or local storage may prevent parts of MediDocs from working correctly. Where applicable law or an advertising provider requires consent for non-essential cookies or personalized advertising, the relevant consent mechanism must be used before those technologies are activated.</p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">7. Data retention and security</h2>
              <p>We retain information for as long as reasonably necessary to provide the service, maintain records, resolve disputes, enforce agreements, and meet legal obligations. We use reasonable technical and organizational measures to protect information, but no internet transmission or storage system can be guaranteed to be completely secure.</p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">8. Your choices and requests</h2>
              <p>Depending on applicable law, you may request access to, correction of, or deletion of personal information associated with your account. You may also choose not to provide optional information, though some features may then be unavailable. Contact us using the details below to make a privacy request.</p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">9. Children's privacy</h2>
              <p>MediDocs is intended for students and adult learners. The platform is not designed to knowingly collect personal information from children in circumstances where parental consent is required. If you believe a child has provided personal information improperly, contact us so we can assess the request.</p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">10. Changes to this policy</h2>
              <p>We may update this policy when our services, legal obligations, or data practices change. The updated version will be published on this page with a revised date.</p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">11. Contact MediDocs</h2>
              <p>For privacy questions or requests, contact:</p>
              <ul className="list-disc list-inside space-y-1">
                <li><strong>Email:</strong> kaigwaakram123@gmail.com</li>
                <li><strong>Phone:</strong> +256 749 846 848</li>
                <li><strong>Location:</strong> Kampala, Uganda</li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default PrivacySection;
