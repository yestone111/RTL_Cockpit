// 时钟分频器：输出 clk_out 为 clk_in 的 4 分频
// 注意：clk_out 经寄存器产生，直连追踪只能标"推断"（修 9 验收点）
module clk_div (
    input  wire clk_in,
    input  wire rst_n,
    output reg  clk_out
);
    reg [1:0] cnt;
    always @(posedge clk_in or negedge rst_n) begin
        if (!rst_n) begin
            cnt     <= 2'd0;
            clk_out <= 1'b0;
        end else begin
            cnt <= cnt + 2'd1;
            if (cnt == 2'd3) clk_out <= ~clk_out;
        end
    end
endmodule
