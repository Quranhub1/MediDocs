import React, { useEffect, useState } from 'react';
import { collection, getDocs, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import AdUnit from './AdUnit';

const Articles = () => {
  const [articles, setArticles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (!db) {
      setLoading(false);
      setError('Database is not configured.');
      return;
    }

    setLoading(true);
    setError(null);

    // Read the collection without orderBy so legacy articles missing createdAt
    // are not silently omitted by Firestore's ordered-query semantics.
    const articlesRef = collection(db, 'articles');
    let active = true;
    const normalizeArticles = (snapshot) => {
      const data = snapshot.docs.map((articleDoc) => ({
        ...articleDoc.data(),
        id: articleDoc.id,
      }));

      const toMillis = (value) => {
        if (!value) return 0;
        if (typeof value.toDate === 'function') return value.toDate().getTime();
        if (typeof value === 'number') return value;
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? 0 : date.getTime();
      };

      return data.sort((a, b) =>
        toMillis(b.createdAt || b.publishedAt || b.updatedAt) -
        toMillis(a.createdAt || a.publishedAt || a.updatedAt)
      );
    };

    const handleLoadError = (err) => {
      console.error('[ARTICLES] Firestore read failed:', {
        code: err?.code,
        message: err?.message,
        error: err,
      });
      if (!active) return;
      setLoading(false);
      setError(
        err?.code === 'permission-denied'
          ? 'Firestore denied access to the articles collection. Confirm that the deployed rules allow public reads and that the app uses the intended Firebase project.'
          : err?.code === 'unavailable'
            ? 'The articles service is temporarily unavailable. Check your connection and try again.'
            : 'We could not retrieve articles from the database. Please try again.'
      );
    };

    let unsubscribe = () => {};
    try {
      unsubscribe = onSnapshot(
        articlesRef,
        (snapshot) => {
          if (!active) return;
          setArticles(normalizeArticles(snapshot));
          setLoading(false);
          setError(null);
        },
        async (listenerError) => {
          // If the realtime listener fails, attempt a one-time read. This lets
          // the tab still display articles when only snapshot listening fails.
          console.warn('[ARTICLES] Realtime listener failed; trying one-time read.', listenerError);
          try {
            const snapshot = await getDocs(articlesRef);
            if (!active) return;
            setArticles(normalizeArticles(snapshot));
            setLoading(false);
            setError(null);
          } catch (readError) {
            handleLoadError(readError || listenerError);
          }
        }
      );
    } catch (err) {
      handleLoadError(err);
    }

    return () => {
      active = false;
      unsubscribe();
    };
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
