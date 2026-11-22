import com.dotcell.demo.BrailleEngine

fun main() {
    val abc = BrailleEngine.translate("abc")
    check(abc.cells == listOf(1, 3, 9))
    check(BrailleEngine.frameBits(listOf(1, 3, 9, 0)) == "100000110000100100000000")
    check(BrailleEngine.translate("안녕").cells.isNotEmpty())
    check(BrailleEngine.translate("가").cells == listOf(8, 35)) // ㄱ(4) + ㅏ(126), demo only
    check(BrailleEngine.translate("⠁").cells == listOf(1))
    check(BrailleEngine.translate("123").cells.size == 4) // number sign
    check(BrailleEngine.translate("hello").pages.size == 2)
    println("BrailleEngine smoke tests passed")
}
