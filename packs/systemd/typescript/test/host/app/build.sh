# The build of the app live.test.ts deploys: what runs is only in dist/.
set -e
mkdir dist
cp app/*.py app/health dist/
