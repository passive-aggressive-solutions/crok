# Sample Controls Integration Co. (demo site source)

Structure demo only. All text, names, contact details and images are placeholders for a fictional company.
This is the Astro 5 source of the generic sample site shown in CROK at /lab/sites. The forms are demo-only:
they send nothing and store nothing.

Rebuild (outside CROK, Astro is not a CROK dependency):

    npm install astro@5
    npx astro build          # static output in dist/
    node <crok>/scripts/lab-sites.mjs sample dist   # writes <crok>/lab-sites/sample
    node <crok>/scripts/lab-sites.mjs preview          # find-and-replace variant from lab-sites/preview-replacements.json
