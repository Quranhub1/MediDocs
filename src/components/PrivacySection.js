import React from 'react';
import BackgroundImages from './BackgroundImages';

const PrivacySection = () => {
  return (
    <section className="relative min-h-screen mb-8" aria-labelledby="privacy-title">
      <BackgroundImages />
      <div className="relative z-10 bg-white/80 dark:bg-gray-900/80 min-h-screen py-12">
        <div className="max-w-4xl mx-auto px-4">
          <h1 id="privacy-title" className="text-3xl font-bold text-gray-900 dark:text-white mb-2">Privacy Policy</h1>
          <p className="text-sm text-gray-600 dark:text-gray-300 mb-6">Last updated: 27 December 2026</p>
          <div className="space-y-6 text-gray-700 dark:text-gray-200">
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-md p-6 space-y-4">
              <p>
                This Privacy Policy explains how MediDocs Uganda ("MediDocs", "we", "us",
                or "our") handles information when you visit medidocs.onrender.com, create
                or use an account, access learning resources, or contact us.
              </p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">1. Information we may collect</h2>
              <ul className="list-disc list-inside space-y-2">
                <li><strong>Account information:</strong> information you provide when registering or managing an account, such as your name and email address.</li>
                <li><strong>Messages and support requests:</strong> information you include in contact forms, emails, or other communications.</li>
                <li><strong>Learning and platform activity:</strong> information required to provide features such as saved resources, study progress, bookmarks, and account preferences.</li>
                <li><strong>Technical information:</strong> information that may be recorded by the browser, hosting, or security services, such as IP address, device and browser details, requested pages, and timestamps.</li>
                <li><strong>Cookies and similar technologies:</strong> data used for functions such as authentication, security, preferences, and advertising where enabled.</li>
              </ul>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">2. How information is used</h2>
              <p>We use information as reasonably necessary to:</p>
              <ul className="list-disc list-inside space-y-2">
                <li>Operate, maintain, secure, and improve the MediDocs platform.</li>
                <li>Create and manage accounts and provide learning features requested by users.</li>
                <li>Respond to enquiries, feedback, and support requests.</li>
                <li>Detect errors, prevent misuse, and protect the platform and its users.</li>
                <li>Meet applicable legal, regulatory, and record-keeping obligations.</li>
              </ul>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">3. Cookies, Google AdSense, and advertising</h2>
              <p>
                MediDocs publishes a Google AdSense publisher verification identifier and
                may use Google advertising services if and when the site and account are
                approved and advertising is enabled. When ads are served, Google and its
                advertising partners may use cookies or similar technologies to store or
                access information on a device, deliver and measure advertisements, prevent
                fraud, limit repeated ads, and, where permitted, personalise advertising.
              </p>
              <p>
                Google's use of information from sites or apps that use its services is
                described in the <a className="text-emerald-700 dark:text-emerald-400 underline" href="https://policies.google.com/technologies/partner-sites" target="_blank" rel="noopener noreferrer">Google Partner Sites policy</a>.
                You can review Google's advertising personalisation controls at
                {' '}<a className="text-emerald-700 dark:text-emerald-400 underline" href="https://adssettings.google.com/" target="_blank" rel="noopener noreferrer">Google Ads Settings</a>.
                Third-party advertising providers may process information under their own
                privacy policies.
              </p>
              <p>
                Advertising availability and personalisation depend on site approval,
                account configuration, your location, applicable law, and your consent
                choices. Where required, non-essential advertising storage or access must
                be controlled through an appropriate consent mechanism before it is used.
                Publishing this policy alone does not collect or record consent.
              </p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">4. Service providers and disclosures</h2>
              <p>
                We may use third-party providers to support hosting, authentication, data
                storage, security, analytics, communications, advertising, and payment
                processing. These providers receive or process information as needed to
                provide their services and may be subject to their own terms and privacy
                notices. We may also disclose information where required by law or where
                reasonably necessary to protect users, the platform, or our legal rights.
              </p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">5. Data retention and security</h2>
              <p>
                We retain information for as long as reasonably necessary for the purpose
                for which it was collected, to provide the service, resolve disputes,
                maintain appropriate records, and meet legal obligations. Retention periods
                may differ depending on the type of information and the service involved.
                We use reasonable safeguards designed to protect information, but no
                internet transmission or storage method can be guaranteed to be completely
                secure.
              </p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">6. International processing</h2>
              <p>
                Some service providers may process or store information in countries other
                than Uganda or the country where you are located. Where this occurs, the
                processing is subject to the relevant provider's arrangements and applicable
                data-protection requirements.
              </p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">7. Your choices and privacy requests</h2>
              <p>
                You can manage cookies through your browser settings, although disabling
                essential cookies or local storage may affect sign-in and other platform
                functions. Depending on applicable law, you may have rights to request access
                to, correction of, deletion of, or restrictions on the use of personal
                information. To make a request, contact us using the details below. We may
                need to verify your identity before responding.
              </p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">8. Children's privacy</h2>
              <p>
                MediDocs is designed for learners and is not intended to knowingly collect
                personal information from children where parental or guardian consent is
                legally required. If you believe a child has provided personal information
                inappropriately, contact us so that we can review the matter.
              </p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">9. Changes to this policy</h2>
              <p>
                We may update this policy when our services, data practices, or legal
                requirements change. The revised policy will be published on this page with
                an updated "Last updated" date.
              </p>

              <h2 className="text-xl font-semibold text-gray-900 dark:text-white">10. Contact us</h2>
              <p>For privacy questions or requests, contact MediDocs Uganda:</p>
              <ul className="list-disc list-inside space-y-1">
                <li><strong>Email:</strong> <a className="text-emerald-700 dark:text-emerald-400 underline" href="mailto:kaigwaakram123@gmail.com">kaigwaakram123@gmail.com</a></li>
                <li><strong>Telephone / WhatsApp:</strong> <a className="text-emerald-700 dark:text-emerald-400 underline" href="tel:+256788326305">+256 788 326 305</a></li>
                <li><strong>Location:</strong> Kampala, Uganda</li>
                <li><strong>Website:</strong> <a className="text-emerald-700 dark:text-emerald-400 underline" href="https://medidocs.onrender.com">medidocs.onrender.com</a></li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default PrivacySection;
