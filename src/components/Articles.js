import React, { useEffect, useState } from 'react';
import AdUnit from './AdUnit';

const Articles = () => {
  const [articles, setArticles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    const loadArticles = async () => {
      try {
        const response = await fetch('/api/articles', { headers: { Accept: 'application/json' } });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) throw new Error(result.error || 'The articles service is temporarily unavailable.');
        if (!active) return;
        setArticles(result.data || []);
        setLoading(false);
        setError(null);
      } catch (err) {
        console.error('[ARTICLES] D1 read failed:', err);
        if (!active) return;
        setLoading(false);
        setError('We could not retrieve articles from the MediDocs database. Please try again.');
      }
    };
    void loadArticles();
    return () => { active = false; };
  }, [retryCount]);

  if (loading) {
    return (
      <section className="py-12 px-4">
        <div className="max-w-3xl mx-auto text-center">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-emerald-500 mb-4 mx-auto"></div>
          <p className="text-gray-500">Loading articles...</p>
        </div>
      </section>
    );
  }

  if (error) {
    return (
      <section className="py-12 px-4">
        <div className="max-w-3xl mx-auto text-center">
          <div className="text-red-500 text-5xl mb-4">⚠️</div>
          <h2 className="text-2xl font-bold text-gray-800 mb-4">Unable to load articles</h2>
          <p className="text-gray-600 mb-6">{error}</p>
          <button onClick={() => { setLoading(true); setRetryCount((count) => count + 1); }} className="px-6 py-3 bg-emerald-500 text-white rounded-xl font-medium hover:bg-emerald-600">
            Try Again
          </button>
        </div>
      </section>
    );
  }

  if (articles.length === 0) {
    return (
      <section className="py-12 px-4">
        <div className="max-w-3xl mx-auto">
          <div className="text-center mb-10">
            <h2 className="text-3xl font-bold text-gray-800 mb-3">Medical Articles</h2>
            <p className="text-gray-600 max-w-xl mx-auto">Explore clinical guides, study tips, and education resources for Ugandan medical and nursing students.</p>
          </div>
          <div className="text-center py-8">
            <p className="text-gray-500">No articles available at the moment.</p>
            <p className="text-gray-400 text-sm mt-2">Check back soon for new medical education content.</p>
          </div>
        </div>
      </section>
    );
  }

  const formatDate = (value) => {
    if (!value) return '';
    const d = value.toDate ? value.toDate() : new Date(value);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-UG', { year: 'numeric', month: 'long', day: 'numeric' });
  };

  return (
    <section className="py-12 px-4">
      <div className="max-w-3xl mx-auto">
        <div className="text-center mb-10">
          <h2 className="text-3xl font-bold text-gray-800 mb-3">Medical Articles</h2>
          <p className="text-gray-600 max-w-xl mx-auto">Explore clinical guides, study tips, and education resources for Ugandan medical and nursing students.</p>
        </div>

        <div className="space-y-6">
          {articles.map((article, index) => (
            <div key={article.id} className="space-y-6">
              <article className="bg-white dark:bg-dark-card rounded-2xl shadow-lg hover:shadow-2xl transition-all border border-gray-100 dark:border-dark-border overflow-hidden">
                <div className="p-6 md:p-8">
                  <div className="flex flex-wrap items-center gap-2 mb-3 text-xs text-gray-500 dark:text-dark-muted">
                    <span>{article.category || 'Medical Education'}</span>
                    <span>·</span>
                    <span>{formatDate(article.createdAt)}</span>
                    {article.readTime && <span>· {article.readTime} min read</span>}
                  </div>
                  <h3 className="text-2xl font-bold text-gray-900 dark:text-dark-text mb-3 line-clamp-2">{article.title || 'Untitled article'}</h3>
                  <p className="text-gray-600 dark:text-dark-muted leading-relaxed mb-6 line-clamp-3">{article.excerpt || article.summary || article.content || ''}</p>
                  <div className="flex items-center justify-between">
                    <button className="touch-target inline-flex items-center gap-2 px-4 py-2 bg-emerald-50 text-emerald-700 font-medium rounded-xl hover:bg-emerald-100 transition-colors text-sm">
                      Read article
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5l7 7-7 7" /></svg>
                    </button>
                  </div>
                </div>
              </article>
              {index < articles.length - 1 && (
                <AdUnit adUnitId={process.env.REACT_APP_MEDIANET_AD_UNIT_ID || 'YOUR_MEDIANET_AD_UNIT_ID'} placement={`article-${index}`} />
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};

export default Articles;
