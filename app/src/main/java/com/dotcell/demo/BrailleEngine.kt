package com.dotcell.demo

/**
 * 6-dot demo translator. Korean is an UNCONTRACTED phoneme-level demonstration,
 * NOT a certified Korean braille transcriber. It omits mandatory contractions,
 * exception rules, punctuation context, foreign-language markers and spacing rules.
 */
object BrailleEngine {
    data class Translation(val cells: List<Int>, val korean: Boolean, val unsupported: Int) {
        val pages: List<List<Int>> get() = cells.chunked(4).map { it + List(4 - it.size) { 0 } }
            .ifEmpty { listOf(listOf(0, 0, 0, 0)) }
    }

    private fun dots(pattern: String): Int = pattern.fold(0) { acc, ch ->
        if (ch in '1'..'6') acc or (1 shl (ch - '1')) else acc
    }

    private val latin = mapOf(
        'a' to "1", 'b' to "12", 'c' to "14", 'd' to "145", 'e' to "15",
        'f' to "124", 'g' to "1245", 'h' to "125", 'i' to "24", 'j' to "245",
        'k' to "13", 'l' to "123", 'm' to "134", 'n' to "1345", 'o' to "135",
        'p' to "1234", 'q' to "12345", 'r' to "1235", 's' to "234", 't' to "2345",
        'u' to "136", 'v' to "1236", 'w' to "2456", 'x' to "1346",
        'y' to "13456", 'z' to "1356"
    ).mapValues { dots(it.value) }

    private val punctuation = mapOf(
        '.' to "256", ',' to "2", '?' to "236", '!' to "235", ':' to "25",
        ';' to "23", '-' to "36", '/' to "34", '\n' to "0", ' ' to "0"
    ).mapValues { dots(it.value) }

    // Unicode syllable order: 19 leading consonants, 21 medial vowels, 28 finals.
    private val initial = listOf(
        "4", "6,4", "14", "24", "6,24", "5", "15", "45", "6,45",
        "6", "6,6", "", "46", "6,46", "56", "124", "125", "145", "245"
    )
    private val medial = listOf(
        "126", "1235", "345", "345,1235", "234", "1345", "156", "34", "136",
        "1236", "1236,1235", "13456", "346", "134", "1234", "1234,1235",
        "134,1235", "146", "246", "2456", "135"
    )
    private val final = listOf(
        "", "1", "1,1", "1,3", "25", "25,13", "25,356", "35",
        "2", "2,1", "2,26", "2,12", "2,3", "2,236", "2,256", "2,356",
        "26", "12", "12,3", "3", "34", "2356", "13", "23", "235", "236", "256", "356"
    )
    private fun addPatterns(out: MutableList<Int>, patterns: String) {
        if (patterns.isNotEmpty()) patterns.split(',').forEach { out.add(dots(it)) }
    }

    fun translate(input: String): Translation {
        val out = mutableListOf<Int>()
        var korean = false
        var unsupported = 0
        var digitRun = false
        for (ch in input.take(1200)) {
            when {
                ch.code in 0x2800..0x283F -> { out.add(ch.code - 0x2800); digitRun = false }
                ch.code in 0xAC00..0xD7A3 -> {
                    korean = true
                    digitRun = false
                    val n = ch.code - 0xAC00
                    addPatterns(out, initial[n / (21 * 28)])
                    addPatterns(out, medial[n / 28 % 21])
                    addPatterns(out, final[n % 28])
                }
                ch in '0'..'9' -> {
                    if (!digitRun) out.add(dots("3456"))
                    digitRun = true
                    val letter = "jabcdefghi"[ch - '0']
                    out.add(latin.getValue(letter))
                }
                ch.lowercaseChar() in 'a'..'z' -> {
                    digitRun = false
                    if (ch.isUpperCase()) out.add(dots("6"))
                    out.add(latin.getValue(ch.lowercaseChar()))
                }
                ch in punctuation -> { digitRun = false; out.add(punctuation.getValue(ch)) }
                ch == '\r' || ch == '\t' -> { digitRun = false; out.add(0) }
                else -> { digitRun = false; unsupported++; out.add(dots("123456")) }
            }
        }
        return Translation(out, korean, unsupported)
    }

    /** 4 cells x 6 dot bits. Within a cell: bit indices 0..5 mean dots 1..6. */
    fun frameBits(cells: List<Int>): String = (cells.take(4) + List((4 - cells.size).coerceAtLeast(0)) { 0 })
        .joinToString("") { cell -> (0..5).joinToString("") { bit -> if (cell and (1 shl bit) != 0) "1" else "0" } }

    fun asUnicode(cells: List<Int>): String = cells.joinToString("") { (0x2800 + it).toChar().toString() }
}
