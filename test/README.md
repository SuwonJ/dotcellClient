Run pure JVM smoke tests (requires Kotlin CLI):

kotlinc app/src/main/java/com/dotcell/demo/BrailleEngine.kt test/BrailleEngineTest.kt -include-runtime -d /tmp/dotcell-test.jar
java -jar /tmp/dotcell-test.jar
